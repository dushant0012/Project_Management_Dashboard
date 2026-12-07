/**
 * Task template: one place for the work every page creates.
 *  · Waiting for you: each page's proposals (the task, how the bot will do it,
 *    what a person must do) to approve, plus finished work waiting for an OK
 *    and stuck tasks.
 *  · Bots: what each bot is doing, how far it got, what's stuck.
 *  · Team: every task in Task Management's own Board / List / Sheet views.
 * Tasks are Task Management tasks; v2 pages link theirs by style
 * "Audit: <page>:<row id>".
 */
import { AlertTriangle, BadgeCheck, Palette, Zap, Bot, Check, CheckCheck, ChevronDown, ChevronRight, ExternalLink, Inbox, Loader2, RotateCcw, Undo2, Users, UserRound } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import "../../../components/task_management/template.css";
import TaskPopup from "../../../components/task_management/popup/TaskPopup";
import { statusReviewRejected } from "../../../components/designer/pipelineShared";
import type { BoardResponse, BoardTask } from "../../../components/task_management/model";
import { peopleOf } from "../../../components/task_management/model";
import { errorMessage, useGetBoardConnectionQuery, useGetBoardQuery, usePatchTaskMutation } from "../../../store/taskManagementApi";
import { useGetLookQuery, useGetPageQuery, useSaveLookMutation, useUpdateRowMetaMutation } from "../../api/v2Api";
import { canSeeTab } from "../../ui/addedColumns";
import { useV2Access } from "../../access/useV2Access";
import { CustomizePanel } from "../../ui/CustomizePanel";
import { assigneeChoices } from "../../../components/task_management/model";
import { accentVars } from "../../ui/look";
import { pageBot, useCreateFixTask } from "../../tasks/fixTask";
import { PROOF_DAYS, useFixProof } from "../../tasks/proof";
import { AUTOPILOT_DAILY_CAP, countDone, doneToday, ruleKey, useAutopilot } from "../../tasks/autopilot";
import { PageTaskViews } from "../../tasks/PageTaskViews";
import { fixStage, FIX_LABEL, taskStyleFor, whoseTurn, type FixStage } from "../../tasks/recordTasks";
import type { TreeRow } from "../../types";
import { rangeForDays, Segmented } from "../../ui/Controls";
import { PageHeader } from "../../ui/PageHeader";
import { SectionTabs, type Section } from "../../ui/SectionTabs";
import { StatCards } from "../../ui/StatCards";
import { auditRows, buildTree } from "../audit/audit";
import { draftFor } from "../audit/AuditOverview";
import type { AuditConfig, Finding } from "../audit/types";

/** A page whose findings become proposals here. */
export interface ProposalSource {
  page: string;
  title: string;
  config: AuditConfig;
  /** Audit pages read a date range; Master pages are asked for their problem rows only. */
  kind: "audit" | "master";
  days?: number;
  params?: Record<string, string | number | boolean | undefined>;
  /** Where "Open page" goes (default /v2/<page>). */
  to?: string;
}

export interface TaskTemplateConfig {
  title: string;
  description: string;
  sources: ProposalSource[];
}

type View = "inbox" | "bots" | "team";

function useBoard() {
  const { data: connection } = useGetBoardConnectionQuery(undefined);
  const connectionKey = connection?.connection_key ?? "";
  const { currentData: board, isError } = useGetBoardQuery(connectionKey, { skip: !connectionKey, pollingInterval: 30_000, skipPollingIfUnfocused: true });
  return { connectionKey, board: board as BoardResponse | undefined, isError };
}

const pageOf = (t: BoardTask, sources: ProposalSource[]) => {
  const m = /^audit:\s*([^:]+):/i.exec(t.style ?? "");
  if (!m) return null;
  return sources.find((s) => s.page.toLowerCase() === m[1].toLowerCase()) ?? { page: m[1], title: m[1] };
};
const rowOf = (t: BoardTask) => /^audit:\s*[^:]+:(.+)$/i.exec(t.style ?? "")?.[1]?.trim() ?? "";
const daysAgo = (iso?: string | null) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : null);

export function TaskTemplate({ config }: { config: TaskTemplateConfig }) {
  const [params, setParams] = useSearchParams();
  const view = (params.get("view") ?? "inbox") as View;
  const { connectionKey, board, isError } = useBoard();
  const tasks = useMemo(() => (board?.tasks ?? []).filter((t) => t.id > 0), [board]);
  const [proposalCounts, setProposalCounts] = useState<Record<string, number>>({});
  const [open, setOpen] = useState<{ id: number; path: string[] } | null>(null);
  const openTask = useCallback((id: number) => setOpen({ id, path: [] }), []);
  const [notice, setNotice] = useState<string | null>(null);
  const reportCount = useCallback((page: string, n: number) => setProposalCounts((c) => (c[page] === n ? c : { ...c, [page]: n })), []);

  const review = tasks.filter((t) => fixStage(t) === "review");
  const stuck = tasks.filter((t) => fixStage(t) === "stuck" || t.run?.state === "failed" || t.run?.state === "blocked");
  const proposals = Object.values(proposalCounts).reduce((a, b) => a + b, 0);
  const running = tasks.filter((t) => t.bot_id && (t.run?.state === "running" || fixStage(t) === "doing")).length;
  const doneWeek = tasks.filter((t) => fixStage(t) === "fixed" && (daysAgo(t.updated_at) ?? 99) <= 7).length;
  const botTasks = tasks.filter((t) => t.bot_id);

  const { data: lookData } = useGetLookQuery("tasks");
  const look = lookData ?? {};
  const [saveLook] = useSaveLookMutation();
  const [customizing, setCustomizing] = useState(false);
  const DEFAULT_NAMES: Record<View, string> = { inbox: "Waiting for you", bots: "Bots", team: "Team" };
  const sections: Section<View>[] = [
    { key: "inbox", label: look.sections?.inbox || DEFAULT_NAMES.inbox, icon: <Inbox size={15} />, count: proposals + review.length + stuck.length },
    { key: "bots", label: look.sections?.bots || DEFAULT_NAMES.bots, icon: <Bot size={15} />, count: botTasks.filter((t) => fixStage(t) !== "fixed").length },
    { key: "team", label: look.sections?.team || DEFAULT_NAMES.team, icon: <Users size={15} />, count: tasks.filter((t) => fixStage(t) !== "fixed").length },
  ];
  const v2 = useV2Access();
  const shownSections = sections.filter((x) => canSeeTab(look, x.key, board?.me, v2.hiddenTabs("tasks")));
  // Only the pages this person may open feed the inbox.
  const sources = useMemo(() => config.sources.filter((x) => v2.canOpen(x.page)), [config.sources, v2]);
  const firstShown = shownSections[0]?.key;
  useEffect(() => {
    if (board && firstShown && !shownSections.some((x) => x.key === view)) setParams((p) => { const n = new URLSearchParams(p); n.set("view", firstShown); return n; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, firstShown, view, shownSections.length]);

  return (
    <div className="space-y-5 p-6" style={accentVars(look.accent)}>
      <PageHeader
        title={look.title || config.title}
        description={look.description || config.description}
        actions={board?.me.can_edit ? <button type="button" onClick={() => setCustomizing(true)} className="btn-secondary inline-flex h-9 items-center gap-1.5"><Palette size={14} /> Customize</button> : undefined}
      />
      {customizing && (
        <CustomizePanel
          look={look}
          defaultTitle={config.title}
          defaultDescription={config.description}
          columns={[]}
          sections={sections.map((x) => ({ key: x.key, label: DEFAULT_NAMES[x.key] }))}
          groups={[]}
          statuses={[]}
          people={board ? assigneeChoices(board) : []}
          onSave={(next) => saveLook({ page: "tasks", data: next }).unwrap()}
          onClose={() => setCustomizing(false)}
        />
      )}
      <StatCards
        stats={[
          { label: "To approve", value: proposals, type: "number", hint: "Proposals from every page" },
          { label: "Work to check", value: review.length, type: "number", hint: "Finished, waiting for your OK" },
          { label: "Stuck", value: stuck.length, type: "number" },
          { label: "Bots working", value: running, type: "number" },
          { label: "Open tasks", value: tasks.filter((t) => fixStage(t) !== "fixed").length, type: "number" },
          { label: "Done this week", value: doneWeek, type: "number" },
        ]}
      />
      <SectionTabs sections={shownSections} value={view} onChange={(v) => setParams((p) => { const n = new URLSearchParams(p); if (v === "inbox") n.delete("view"); else n.set("view", v); return n; }, { replace: true })} />
      {notice && (
        <div role="status" className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-2 text-[15px] text-dark-text">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">×</button>
        </div>
      )}
      {isError && <div className="rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-6 text-center text-[15px] text-dark-text">Task Management couldn't be reached.</div>}
      {!board && !isError && <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-10 text-center text-[15px] text-dark-text3">Loading tasks…</div>}

      {board && (
        <div className={view === "inbox" ? "space-y-6" : "hidden"}>
          {(review.length > 0 || stuck.length > 0) && (
            <div className="grid gap-4 lg:grid-cols-2">
              <TaskBlock title="Finished, waiting for your OK" empty="Nothing to check." tasks={review} sources={config.sources} onOpen={openTask} actions={(t) => <ReviewActions task={t} board={board} connectionKey={connectionKey} onDone={setNotice} />} />
              <TaskBlock title="Stuck or failed" empty="Nothing stuck." tasks={stuck} sources={config.sources} onOpen={openTask} tone="red" />
            </div>
          )}
          <div className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
            <div className="flex flex-wrap items-center gap-2 border-b border-dark-border px-4 py-2.5">
              <BadgeCheck size={15} className="text-emerald-500" />
              <h2 className="text-[15px] font-bold text-dark-text">Did the fixes work?</h2>
              <span className="text-[15px] text-dark-text3">Each finished fix is checked against the live numbers; if the problem is still there {PROOF_DAYS} days later, it comes back here.</span>
            </div>
            <ul className="divide-y divide-dark-border empty:px-4 empty:py-3 empty:text-[15px] empty:text-dark-text3 empty:after:content-['No_finished_fixes_to_check_yet.']">
              {sources.map((s) => <SourceProof key={s.page} source={s} tasks={tasks} board={board} connectionKey={connectionKey} onOpen={openTask} onNotice={setNotice} />)}
            </ul>
          </div>
          <div className="space-y-4">
            <div className="flex items-baseline justify-between">
              <h2 className="text-[17px] font-bold text-dark-text">Proposals to approve</h2>
              <span className="text-[15px] text-dark-text3">Approve and the page's bot gets the task, with the steps as its checklist.</span>
            </div>
            {sources.map((s) => (
              <SourceProposals key={s.page} source={s} board={board} connectionKey={connectionKey} tasks={tasks} onCount={reportCount} onNotice={setNotice} />
            ))}
          </div>
        </div>
      )}

      {board && view === "bots" && <BotsView board={board} tasks={tasks} sources={config.sources} onOpen={openTask} />}

      {board && view === "team" && (
        <PageTaskViews board={board} connectionKey={connectionKey} tasks={tasks} newTaskStyle="" storageKey="v2:tasks:team" emptyText="No tasks yet." />
      )}

      {board && open !== null && (
        <div className="tm-root">
          <TaskPopup
            key={`${open.id}:${open.path.join("/")}`}
            taskId={open.id}
            path={open.path}
            depth={open.path.length}
            connectionKey={connectionKey}
            board={board}
            notify={(text) => setNotice(text)}
            onClose={() => setOpen(open.path.length ? { id: open.id, path: open.path.slice(0, -1) } : null)}
            onOpenPath={(path) => setOpen({ id: open.id, path })}
            onNavigate={(depth) => setOpen({ id: open.id, path: open.path.slice(0, Math.max(0, depth)) })}
            onDeleted={() => setOpen(null)}
            siblingTaskIds={tasks.map((t) => t.id)}
            onOpenTask={(id) => setOpen({ id, path: [] })}
          />
        </div>
      )}
    </div>
  );
}

// ── Waiting for you ─────────────────────────────────────────────────────

/** One page's finished fixes: how many are proved, being watched, or didn't work (those can go back to the bot). */
function SourceProof({ source, tasks, board, connectionKey, onOpen, onNotice }: { source: ProposalSource; tasks: BoardTask[]; board: BoardResponse; connectionKey: string; onOpen: (id: number) => void; onNotice: (t: string) => void }) {
  const { proofs, proved, watching, failed } = useFixProof(source, tasks);
  const [patch] = usePatchTaskMutation();
  if (!proofs.length) return null;
  const back = async (t: BoardTask) => {
    try {
      await patch({ connectionKey, id: t.id, patch: { status: statusReviewRejected(t.progress ?? 0) } }).unwrap();
      onNotice(`Sent back: ${t.image_label}`);
    } catch (e) {
      onNotice(errorMessage(e));
    }
  };
  return (
    <li className="px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2 text-[15px]">
        <b className="text-dark-text">{source.title}</b>
        {proved > 0 && <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[13px] font-semibold text-emerald-700 dark:text-emerald-300">{proved} proved</span>}
        {watching > 0 && <span className="rounded-full bg-dark-bg3 px-2 py-0.5 text-[13px] font-semibold text-dark-text2">{watching} being watched</span>}
        {failed > 0 && <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[13px] font-semibold text-red-700 dark:text-red-300">{failed} didn't work</span>}
      </div>
      <ul className="mt-1 space-y-1">
        {proofs.filter((p) => p.state === "failed" || p.state === "watching").slice(0, 8).map((p) => (
          <li key={p.task.id} className="flex flex-wrap items-center gap-2 text-[15px]">
            <span className={`h-2 w-2 shrink-0 rounded-full ${p.state === "failed" ? "bg-red-500" : "bg-slate-400"}`} />
            <button type="button" onClick={() => onOpen(p.task.id)} className="min-w-0 flex-1 truncate text-left text-dark-text hover:text-dark-accent">{p.task.image_label}</button>
            <span className="text-dark-text3">{p.state === "failed" ? `done ${p.days} days ago, problem still there` : `problem still showing · checked again ${p.recheck}`}</span>
            {p.state === "failed" && board.me.can_review && <button type="button" onClick={() => void back(p.task)} className="btn-secondary inline-flex h-7 items-center gap-1 text-[15px]"><Undo2 size={12} /> Send back{p.task.bot_name ? ` to ${p.task.bot_name}` : ""}</button>}
          </li>
        ))}
      </ul>
    </li>
  );
}

function ReviewActions({ task, board, connectionKey, onDone }: { task: BoardTask; board: BoardResponse; connectionKey: string; onDone: (t: string) => void }) {
  const [patch, { isLoading }] = usePatchTaskMutation();
  if (!board.me.can_review) return null;
  const go = async (status: string, msg: string) => {
    try {
      await patch({ connectionKey, id: task.id, patch: { status } }).unwrap();
      onDone(msg);
    } catch (e) {
      onDone(errorMessage(e));
    }
  };
  return (
    <>
      <button type="button" disabled={isLoading} onClick={() => void go("Done", `Approved: ${task.image_label}`)} className="btn-primary inline-flex h-8 items-center gap-1.5">
        <Check size={13} /> Approve work
      </button>
      <button type="button" disabled={isLoading} onClick={() => void go(statusReviewRejected(task.progress ?? 0), `Sent back: ${task.image_label}`)} className="btn-secondary inline-flex h-8 items-center gap-1.5">
        <Undo2 size={13} /> Send back
      </button>
    </>
  );
}

function TaskBlock({ title, empty, tasks, sources, onOpen, actions, tone }: { title: string; empty: string; tasks: BoardTask[]; sources: ProposalSource[]; onOpen: (id: number) => void; actions?: (t: BoardTask) => ReactNode; tone?: "red" }) {
  return (
    <div className={`overflow-hidden rounded-2xl border bg-dark-bg2 shadow-sm ${tone === "red" ? "border-red-500/30" : "border-dark-border"}`}>
      <div className="flex items-center justify-between border-b border-dark-border px-4 py-2.5">
        <span className="text-[15px] font-bold text-dark-text">{title}</span>
        <span className="text-[15px] font-semibold text-dark-text3">{tasks.length}</span>
      </div>
      {tasks.length === 0 && <div className="px-4 py-6 text-center text-[15px] text-dark-text3">{empty}</div>}
      <ul className="divide-y divide-dark-border">
        {tasks.slice(0, 12).map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <TaskLine task={t} sources={sources} onOpen={onOpen} />
            {actions && <span className="ml-auto flex gap-2">{actions(t)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

const STAGE_TONE: Record<FixStage, string> = {
  open: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
  doing: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  stuck: "bg-red-500/10 text-red-700 dark:text-red-300",
  sent_back: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
  review: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  fixed: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
};

function TaskLine({ task: t, sources, onOpen }: { task: BoardTask; sources: ProposalSource[]; onOpen: (id: number) => void }) {
  const page = pageOf(t, sources);
  const stage = fixStage(t);
  return (
    <span className="flex min-w-[14rem] flex-1 flex-col">
      <button type="button" onClick={() => onOpen(t.id)} className="truncate text-left text-[15px] font-semibold text-dark-text hover:text-dark-accent">
        {t.image_label}
      </button>
      <span className="flex flex-wrap items-center gap-1.5 text-[13px] text-dark-text3">
        <span className={`rounded-full px-1.5 py-px font-semibold ${STAGE_TONE[stage]}`}>{FIX_LABEL[stage]}</span>
        {page && (
          <Link to={`/v2/${page.page}${rowOf(t) ? `?row=${encodeURIComponent(rowOf(t))}` : ""}`} className="inline-flex items-center gap-0.5 hover:text-dark-accent">
            {page.title} <ExternalLink size={10} />
          </Link>
        )}
        <span>· {whoseTurn(t) || "–"}</span>
        {t.due_date && <span>· due {t.due_date}</span>}
        {t.run?.message && <span className="truncate">· {t.run.message}</span>}
      </span>
    </span>
  );
}

interface Proposal {
  row: TreeRow;
  finding: Finding;
}

/** Loads one page and lists its open problems that have no task yet. */
function SourceProposals({ source, board, connectionKey, tasks, onCount, onNotice }: { source: ProposalSource; board: BoardResponse; connectionKey: string; tasks: BoardTask[]; onCount: (page: string, n: number) => void; onNotice: (t: string) => void }) {
  const range = useMemo(() => (source.kind === "audit" && source.days ? rangeForDays(source.days) : null), [source]);
  const { data, isFetching, isError } = useGetPageQuery({ page: source.page, start: range?.start, end: range?.end, params: source.params });
  const [smaller, setSmaller] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState<{ done: number; of: number } | null>(null);
  const create = useCreateFixTask();
  const bot = pageBot(board, source.config.bot);

  const all = useMemo(() => {
    if (!data) return [] as Proposal[];
    const tree = buildTree(data.rows);
    const audited = auditRows(tree, source.config);
    const taken = new Set(tasks.filter((t) => (t.style ?? "").toLowerCase().startsWith(`audit: ${source.page}:`.toLowerCase())).map((t) => `${(t.style ?? "").toLowerCase()}|${t.image_label}`));
    const out: Proposal[] = [];
    const walk = (r: TreeRow) => {
      for (const f of audited.get(r.id)?.findings ?? []) {
        if (f.check.key.startsWith("children-")) continue;
        const d = draftFor(f, r);
        if (taken.has(`${taskStyleFor(source.page, r.id).toLowerCase()}|${d.title}`)) continue;
        out.push({ row: r, finding: f });
      }
      r.children.forEach(walk);
    };
    tree.forEach(walk);
    return out.sort((a, b) => (a.finding.check.severity === b.finding.check.severity ? 0 : a.finding.check.severity === "problem" ? -1 : 1));
  }, [data, tasks, source]);
  // Kinds on autopilot never wait for a click: the bot gets them straight away (never ones that need a person).
  const autopilot = useAutopilot();
  const isAuto = (p: Proposal) => Boolean(bot && autopilot.rules[ruleKey(source.page, p.finding.check.key)] && !draftFor(p.finding, p.row).human);
  const autos = all.filter(isAuto);
  const manual = all.filter((p) => !isAuto(p));
  const shown = smaller ? manual : manual.filter((p) => p.finding.check.severity === "problem");
  useEffect(() => onCount(source.page, shown.length), [shown.length, source.page, onCount]);
  const running = useRef(false);
  const sent = useRef(new Set<string>());
  const [autoDone, setAutoDone] = useState(0);
  useEffect(() => {
    if (!bot || !board.me.can_create || running.current || autos.length === 0) return;
    const todo = autos.filter((p) => !sent.current.has(`${p.row.id}|${p.finding.check.key}`)).slice(0, Math.max(0, AUTOPILOT_DAILY_CAP - doneToday()));
    if (!todo.length) return;
    running.current = true;
    void (async () => {
      let n = 0;
      for (const p of todo) {
        sent.current.add(`${p.row.id}|${p.finding.check.key}`);
        try {
          await create({ board, connectionKey, style: taskStyleFor(source.page, p.row.id), draft: draftFor(p.finding, p.row), owner: `bot:${bot.id}`, autopilot: true });
          n += 1;
          countDone();
        } catch {
          /* leave it for the next visit */
        }
      }
      running.current = false;
      if (n) {
        setAutoDone((x) => x + n);
        onNotice(`Autopilot: ${bot.name} started ${n} ${source.title} fix${n === 1 ? "" : "es"} without asking.`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autos.length, bot?.id, board.me.can_create]);
  const autoKinds = Object.keys(autopilot.rules).filter((k) => k.startsWith(`${source.page}|`)).length;

  const approveAll = async () => {
    if (!window.confirm(`Approve ${shown.length} ${source.title} proposal${shown.length === 1 ? "" : "s"}? ${bot ? `${bot.name} gets them.` : "Each goes to the row's owner."}`)) return;
    setBusy({ done: 0, of: shown.length });
    let n = 0;
    for (const p of shown) {
      try {
        await create({ board, connectionKey, style: taskStyleFor(source.page, p.row.id), draft: draftFor(p.finding, p.row), owner: bot ? `bot:${bot.id}` : p.row.meta?.owner || "", approved: true });
        n += 1;
      } catch {
        /* keep going */
      }
      setBusy({ done: n, of: shown.length });
    }
    setBusy(null);
    onNotice(`${n} ${source.title} fix${n === 1 ? "" : "es"} approved${bot ? ` and handed to ${bot.name}` : ""}.`);
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-dark-border px-4 py-2.5">
        <button type="button" onClick={() => setCollapsed((c) => !c)} className="inline-flex items-center gap-1.5 text-[15px] font-bold text-dark-text">
          {collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
          {source.title}
        </button>
        <span className="rounded-full bg-dark-bg3 px-2 py-0.5 text-[13px] font-semibold text-dark-text2">{isFetching && !data ? "…" : shown.length}</span>
        {bot && (
          <span className="inline-flex items-center gap-1 text-[15px] text-dark-text3">
            <Bot size={12} /> {bot.name}
          </span>
        )}
        <Link to={source.to ?? `/v2/${source.page}`} className="inline-flex items-center gap-0.5 text-[15px] text-dark-text3 hover:text-dark-accent">
          Open page <ExternalLink size={11} />
        </Link>
        {autoKinds > 0 && (
          <Link to="/v2/company" className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[13px] font-semibold text-emerald-700 dark:text-emerald-300" title="Kinds of fix the bot does without asking">
            <Zap size={11} /> {autoKinds} on autopilot{autoDone ? ` · ${autoDone} started now` : ""}
          </Link>
        )}
        <span className="ml-auto flex items-center gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[15px] text-dark-text2">
            <input type="checkbox" checked={smaller} onChange={(e) => setSmaller(e.target.checked)} className="accent-indigo-500" />
            Smaller issues too
          </label>
          {shown.length > 1 && board.me.can_create && (
            <button type="button" disabled={!!busy} onClick={() => void approveAll()} className="btn-primary inline-flex h-8 items-center gap-1.5">
              {busy ? <Loader2 size={13} className="animate-spin" /> : <CheckCheck size={13} />}
              {busy ? `Approving ${busy.done}/${busy.of}` : `Approve all ${shown.length}`}
            </button>
          )}
        </span>
      </div>
      {!collapsed && (
        <>
          {isError && <div className="px-4 py-5 text-[15px] text-dark-text3">This page couldn't be loaded.</div>}
          {!isError && data && shown.length === 0 && <div className="px-4 py-5 text-[15px] text-dark-text3">Nothing waiting. {all.length > 0 && !smaller ? `${all.length} smaller issues hidden.` : ""}</div>}
          <ul className="divide-y divide-dark-border">
            {shown.slice(0, 25).map((p) => (
              <ProposalLine key={`${p.row.id}|${p.finding.check.key}`} proposal={p} source={source} board={board} connectionKey={connectionKey} botName={bot?.name} botId={bot?.id} onNotice={onNotice}
                onAlways={bot && board.me.role === "admin" ? () => {
                  const same = all.filter((x) => x.finding.check.key === p.finding.check.key && !draftFor(x.finding, x.row).human).length;
                  if (!window.confirm(`From now on ${bot.name} does every "${p.finding.check.label}" fix on ${source.title} without asking you (${same} waiting now, at most ${AUTOPILOT_DAILY_CAP} a day). You can turn this off on the Company page.`)) return;
                  void autopilot.set(ruleKey(source.page, p.finding.check.key), { label: p.finding.check.label, page: source.title, by: board.me.name, at: new Date().toISOString().slice(0, 10) });
                } : undefined} />
            ))}
          </ul>
          {shown.length > 25 && (
            <div className="border-t border-dark-border px-4 py-2 text-[15px] text-dark-text3">
              {shown.length - 25} more on the{" "}
              <Link to={source.to ?? `/v2/${source.page}`} className="font-semibold text-dark-accent hover:underline">
                {source.title} page
              </Link>
              .
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ProposalLine({ proposal: { row, finding }, source, board, connectionKey, botName, botId, onNotice, onAlways }: { proposal: Proposal; source: ProposalSource; board: BoardResponse; connectionKey: string; botName?: string; botId?: string; onNotice: (t: string) => void; onAlways?: () => void }) {
  const [openSteps, setOpenSteps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  const create = useCreateFixTask();
  const [updateMeta] = useUpdateRowMetaMutation();
  const draft = draftFor(finding, row);
  if (gone) return null;
  const approve = async () => {
    setBusy(true);
    try {
      await create({ board, connectionKey, style: taskStyleFor(source.page, row.id), draft, owner: botId ? `bot:${botId}` : row.meta?.owner || "", approved: true });
      setGone(true);
      onNotice(`Approved: ${draft.title}${botName ? ` · ${botName} has it` : ""}`);
    } catch (e) {
      onNotice(errorMessage(e));
      setBusy(false);
    }
  };
  const notNow = async () => {
    await updateMeta({ page: source.page, row: row.id, change: { dismiss: { key: finding.check.key, reason: "Not now (from Tasks)", days: 14 } } });
    setGone(true);
  };
  const problem = finding.check.severity === "problem";
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-start gap-3">
        <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${problem ? "bg-red-500" : "bg-amber-500"}`} />
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-dark-text">{draft.title}</div>
          <div className="mt-0.5 text-[15px] text-dark-text3">
            <Link to={`/v2/${source.page}?row=${encodeURIComponent(row.id)}`} className="hover:text-dark-accent">
              {row.title}
            </Link>
            {finding.message && <> · {finding.message}</>}
          </div>
          {draft.steps.length > 0 && (
            <button type="button" onClick={() => setOpenSteps((o) => !o)} className="mt-1 inline-flex items-center gap-1 text-[15px] font-medium text-indigo-600 hover:underline dark:text-indigo-300">
              {openSteps ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {botName ? `How ${botName} will do it` : "How to do it"} ({draft.steps.length} steps)
            </button>
          )}
          {openSteps && (
            <ol className="mt-1.5 space-y-1 pl-1">
              {draft.steps.map((s, i) => (
                <li key={i} className="flex gap-2 text-[15px] text-dark-text2">
                  <span className="mt-px grid h-[17px] w-[17px] shrink-0 place-items-center rounded-full bg-indigo-500/10 text-[13px] font-bold text-indigo-700 dark:text-indigo-300">{i + 1}</span>
                  {s}
                </li>
              ))}
            </ol>
          )}
          {draft.human && (
            <div className="mt-1.5 inline-flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2 py-1 text-[15px] text-amber-800 dark:text-amber-200">
              <UserRound size={12} className="mt-0.5 shrink-0" /> {draft.human}
            </div>
          )}
        </div>
        <span className="flex shrink-0 items-center gap-2">
          {board.me.can_create && (
            <button type="button" disabled={busy} onClick={() => void approve()} className="btn-primary inline-flex h-8 items-center gap-1.5">
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
              {botName ? `Approve · ${botName}` : "Approve"}
            </button>
          )}
          <Link to={`/v2/${source.page}?row=${encodeURIComponent(row.id)}`} className="btn-secondary inline-flex h-8 items-center gap-1.5" title="Open it on its page to edit the plan first">
            Edit first
          </Link>
          {onAlways && !draft.human && (
            <button type="button" onClick={onAlways} className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[15px] font-semibold text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-300" title="The bot does every fix of this kind without asking">
              <Zap size={12} /> Always do this kind
            </button>
          )}
          <button type="button" onClick={() => void notNow()} className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[15px] text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text" title="Hide it for 14 days">
            <RotateCcw size={12} /> Not now
          </button>
        </span>
      </div>
    </li>
  );
}

// ── Bots ───────────────────────────────────────────────────────────────

function BotsView({ board, tasks, sources, onOpen }: { board: BoardResponse; tasks: BoardTask[]; sources: ProposalSource[]; onOpen: (id: number) => void }) {
  const [filter, setFilter] = useState<"open" | "all">("open");
  const bots = (board.bots ?? []).filter((b) => b.enabled !== false);
  const people = useMemo(() => {
    const m = new Map<string, BoardTask[]>();
    for (const t of tasks) if (!t.bot_id) for (const p of peopleOf(t.assigned_user)) m.set(p, [...(m.get(p) ?? []), t]);
    return m;
  }, [tasks]);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <span className="text-[15px] text-dark-text3">Each bot's tasks: what it's doing now, what's stuck and what it finished. Click a task for its Activity and reports.</span>
        <Segmented options={[{ key: "open", label: "Open" }, { key: "all", label: "All" }]} value={filter} onChange={setFilter} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {bots.map((b) => {
          const mine = tasks.filter((t) => t.bot_id === b.id);
          const list = filter === "open" ? mine.filter((t) => fixStage(t) !== "fixed") : mine;
          const count = (s: FixStage) => mine.filter((t) => fixStage(t) === s).length;
          const runningNow = mine.find((t) => t.run?.state === "running");
          return (
            <div key={b.id} className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
              <div className="flex items-center gap-3 border-b border-dark-border px-4 py-3">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                  <Bot size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-bold text-dark-text">{b.name}</div>
                  <div className="text-[15px] text-dark-text3">
                    {runningNow ? `Working on: ${runningNow.image_label}` : b.last_seen ? `Last seen ${new Date(b.last_seen).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "Not seen yet"}
                  </div>
                </div>
                <span className={`rounded-full px-2 py-0.5 text-[13px] font-semibold ${b.availability === "available" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : b.availability === "busy" ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : "bg-slate-500/10 text-slate-600 dark:text-slate-300"}`}>{b.availability}</span>
              </div>
              <div className="grid grid-cols-4 divide-x divide-dark-border border-b border-dark-border text-center">
                {(
                  [
                    ["To do", count("open") + count("sent_back")],
                    ["Doing", count("doing")],
                    ["Stuck", count("stuck")],
                    ["To check", count("review")],
                  ] as const
                ).map(([l, n]) => (
                  <div key={l} className="px-2 py-2">
                    <div className={`text-[20px] font-bold tabular-nums ${l === "Stuck" && n ? "text-red-600 dark:text-red-300" : "text-dark-text"}`}>{n}</div>
                    <div className="text-[13px] text-dark-text3">{l}</div>
                  </div>
                ))}
              </div>
              {list.length === 0 && <div className="px-4 py-5 text-center text-[15px] text-dark-text3">{mine.length ? "All done." : "No tasks yet. Approve a proposal to give it one."}</div>}
              <ul className="divide-y divide-dark-border">
                {list.slice(0, 8).map((t) => (
                  <li key={t.id} className="flex items-center gap-2 px-4 py-2">
                    <TaskLine task={t} sources={sources} onOpen={onOpen} />
                    {typeof t.run?.progress === "number" && (
                      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-dark-bg3">
                        <span className="block h-full rounded-full bg-indigo-500" style={{ width: `${Math.round(t.run.progress * (t.run.progress <= 1 ? 100 : 1))}%` }} />
                      </span>
                    )}
                    {(fixStage(t) === "stuck" || t.run?.state === "failed") && <AlertTriangle size={14} className="text-red-500" />}
                  </li>
                ))}
              </ul>
              {list.length > 8 && <div className="border-t border-dark-border px-4 py-2 text-[15px] text-dark-text3">{list.length - 8} more in Team.</div>}
            </div>
          );
        })}
      </div>
      {people.size > 0 && (
        <div className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
          <div className="border-b border-dark-border px-4 py-2.5 text-[15px] font-bold text-dark-text">People</div>
          <div className="grid divide-y divide-dark-border sm:grid-cols-2 sm:divide-y-0">
            {[...people.entries()].map(([name, ts]) => (
              <div key={name} className="flex items-center gap-3 px-4 py-2.5">
                <UserRound size={15} className="text-dark-text3" />
                <span className="flex-1 text-[15px] font-semibold text-dark-text">{name}</span>
                <span className="text-[15px] text-dark-text3">{ts.filter((t) => fixStage(t) !== "fixed").length} open · {ts.filter((t) => fixStage(t) === "stuck").length} stuck</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
