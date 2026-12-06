/**
 * Company — the owner's exit view. One page that answers: how much of the
 * company runs without a person, which department is how far along, and
 * exactly what still needs a human (and why), so each can be removed.
 * Every department climbs the same ladder:
 *   1 sees its problems → 2 proposes the fix → 3 a bot does approved fixes →
 *   4 the bot does some kinds without asking (autopilot) → 5 proves they worked.
 */
import { Bot, Check, ExternalLink, Hand, KeyRound, ShieldAlert, UserRound, Zap } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import type { BoardResponse, BoardTask } from "../../components/task_management/model";
import { useGetPageQuery, useGetWorkDoneQuery, useGetWorkspaceQuery } from "../api/v2Api";
import { tasksPage } from "../pages/tasks";
import { useAutopilot } from "../tasks/autopilot";
import { useV2Access } from "../access/useV2Access";
import { pageBot } from "../tasks/fixTask";
import { useFixProof } from "../tasks/proof";
import { fixStage, usePageTasks } from "../tasks/recordTasks";
import type { ProposalSource } from "../templates/task/TaskTemplate";
import { auditRows, buildTree } from "../templates/audit/audit";
import type { TreeRow } from "../types";
import { rangeForDays } from "../ui/Controls";
import { PageHeader } from "../ui/PageHeader";

interface Dept {
  page: string;
  title: string;
  bot: string;
  /** Work no bot can do: it needs hands or a signature. */
  hands?: string;
  source?: ProposalSource;
}

const src = (page: string) => tasksPage.sources.find((s) => s.page === page);
const DEPTS: Dept[] = [
  { page: "sales", title: "Sales", bot: "sales-bot", source: src("sales") },
  { page: "products", title: "Products", bot: "listing-bot", source: src("products") },
  { page: "wholesale", title: "Wholesale", bot: "wholesale-bot", source: src("wholesale") },
  { page: "factory-orders", title: "Factory Orders", bot: "factory-bot", hands: "Paying deposits, and approving samples you have to see and touch." },
  { page: "pick-desk", title: "Pick Desk", bot: "orders-bot", hands: "Picking and packing in the warehouse." },
  { page: "orders", title: "Orders", bot: "orders-bot", source: src("orders"), hands: "Driving to vendors for pickups." },
  { page: "customer-service", title: "Customer Service", bot: "cs-bot", source: src("customer-service"), hands: "Refunds and order changes are Frank's call today." },
  { page: "bookkeeping", title: "Bookkeeping", bot: "bookkeeping-bot", source: src("bookkeeping"), hands: "Saying yes before anything is cancelled or paid." },
  { page: "seo", title: "SEO", bot: "seo-bot", source: src("seo") },
  { page: "email-marketing", title: "Email Marketing", bot: "email-bot", source: src("email-marketing") },
];

const pageOf = (t: BoardTask) => /^audit:\s*([^:]+):/i.exec(t.style ?? "")?.[1]?.toLowerCase() ?? "";
const needsPerson = (t: BoardTask) => /Needs from a person:\s*(.+)/i.exec(t.note ?? "")?.[1]?.split("\n")[0] ?? "";
const recent = (t: BoardTask, days: number) => (t.updated_at ? Date.now() - new Date(t.updated_at).getTime() < days * 86_400_000 : false);

const LADDER = ["Sees its problems", "Proposes the fix", "Bot does approved fixes", "Does some without asking", "Proves the fix worked"];

export function CompanyPage() {
  const { board } = usePageTasks("company");
  const tasks = useMemo(() => (board?.tasks ?? []).filter((t) => t.id > 0), [board]);
  const autopilot = useAutopilot();
  const { data: work } = useGetWorkDoneQuery({ page: "tasks", days: 7 });

  const open = tasks.filter((t) => fixStage(t) !== "fixed");
  const openBot = open.filter((t) => t.bot_id);
  const done7 = tasks.filter((t) => fixStage(t) === "fixed" && recent(t, 7));
  const done7Bot = done7.filter((t) => t.bot_id);
  const waiting = tasks.filter((t) => fixStage(t) === "review" || fixStage(t) === "stuck");
  const person = open.filter((t) => needsPerson(t));
  const share = open.length ? Math.round((openBot.length / open.length) * 100) : 0;
  const rules = Object.entries(autopilot.rules);
  const v2 = useV2Access();
  const depts = DEPTS.filter((d) => v2.canOpen(d.page));

  return (
    <div className="space-y-5 p-6">
      <PageHeader title="Company" description="How much runs without a person, and exactly what still needs one." />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Big label="Open work held by bots" value={`${share}%`} hint={`${openBot.length} of ${open.length} open tasks`} bar={share} />
        <Big label="Finished in 7 days" value={String(done7.length)} hint={`${done7Bot.length} by bots · ${done7.length - done7Bot.length} by people`} />
        <Big label="Waiting on you" value={String(waiting.length)} hint="Work to check or stuck" tone={waiting.length ? "amber" : undefined} to="/v2/tasks" />
        <Big label="Need a person" value={String(person.length)} hint="A decision, money or a login" tone={person.length ? "amber" : undefined} />
        <Big label="Kinds on autopilot" value={String(rules.length)} hint="Done without asking" tone={rules.length ? "green" : undefined} />
      </div>

      <section className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
        <div className="flex flex-wrap items-center gap-2 border-b border-dark-border px-4 py-3">
          <h2 className="text-[15px] font-bold text-dark-text">Departments</h2>
          <span className="text-[15px] text-dark-text3">Each one climbs the same 5 steps to running by itself.</span>
          <span className="ml-auto hidden gap-3 text-[13px] text-dark-text3 lg:flex">{LADDER.map((l, i) => <span key={l}><b className="text-dark-text2">{i + 1}</b> {l}</span>)}</span>
        </div>
        <ul className="divide-y divide-dark-border">
          {depts.map((d) => <DeptRow key={d.page} dept={d} board={board} tasks={tasks} autoKinds={rules.filter(([k]) => k.startsWith(`${d.page}|`)).length} />)}
        </ul>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
          <div className="flex items-center gap-2 border-b border-dark-border px-4 py-3"><Hand size={15} className="text-amber-500" /><h2 className="text-[15px] font-bold text-dark-text">What still needs a human</h2></div>
          <ul className="divide-y divide-dark-border text-[15px]">
            {waiting.length > 0 && (
              <li className="flex items-center gap-2 px-4 py-2.5"><Check size={14} className="shrink-0 text-dark-text3" /><span className="flex-1 text-dark-text">{waiting.length} finished or stuck task{waiting.length === 1 ? "" : "s"} waiting for a yes or a nudge</span><Link to="/v2/tasks" className="text-[15px] font-semibold text-dark-accent">Open Tasks</Link></li>
            )}
            {person.slice(0, 8).map((t) => (
              <li key={t.id} className="flex items-start gap-2 px-4 py-2.5"><UserRound size={14} className="mt-0.5 shrink-0 text-dark-text3" /><span className="min-w-0 flex-1"><span className="text-dark-text">{needsPerson(t)}</span><span className="block truncate text-[15px] text-dark-text3">{t.image_label}</span></span></li>
            ))}
            {depts.filter((d) => d.source).map((d) => <AccessGaps key={d.page} dept={d} />)}
            {depts.filter((d) => d.hands).map((d) => (
              <li key={d.page} className="flex items-start gap-2 px-4 py-2.5"><Hand size={14} className="mt-0.5 shrink-0 text-dark-text3" /><span className="flex-1"><span className="text-dark-text">{d.hands}</span><span className="block text-[15px] text-dark-text3">{d.title} · needs a person for now</span></span></li>
            ))}
          </ul>
        </section>

        <section className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
          <div className="flex items-center gap-2 border-b border-dark-border px-4 py-3"><Zap size={15} className="text-emerald-500" /><h2 className="text-[15px] font-bold text-dark-text">Autopilot rules</h2><span className="text-[15px] text-dark-text3">Fixes a bot does without asking</span></div>
          {rules.length === 0 ? (
            <p className="px-4 py-6 text-[15px] text-dark-text3">None yet. On <Link to="/v2/tasks" className="font-semibold text-dark-accent">Tasks</Link>, press “Always do this kind” on a proposal you'd approve every time. Fixes that need money or a decision can't go on autopilot.</p>
          ) : (
            <ul className="divide-y divide-dark-border text-[15px]">
              {rules.map(([k, r]) => (
                <li key={k} className="flex items-center gap-2 px-4 py-2.5">
                  <Zap size={14} className="shrink-0 text-emerald-500" />
                  <span className="min-w-0 flex-1"><span className="text-dark-text">{r.label}</span><span className="block text-[15px] text-dark-text3">{r.page} · set by {r.by} on {r.at}</span></span>
                  {board?.me.role === "admin" && <button type="button" onClick={() => void autopilot.set(k, null)} className="btn-secondary h-7 text-[15px]">Turn off</button>}
                </li>
              ))}
            </ul>
          )}
          <p className="flex items-start gap-2 border-t border-dark-border px-4 py-2.5 text-[15px] text-dark-text3"><ShieldAlert size={13} className="mt-0.5 shrink-0" /> Limits: at most 25 autopilot fixes a day, never anything that spends money or changes an order. For now the autopilot starts fixes while the Tasks page is open.</p>
        </section>
      </div>

      {work && work.people.length > 0 && (
        <section className="rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
          <h2 className="mb-2 text-[15px] font-bold text-dark-text">Who did the work, last 7 days</h2>
          <div className="flex flex-wrap gap-2">{work.people.map((p) => <span key={p.name} className="rounded-xl bg-dark-bg px-3 py-1.5 text-[15px] text-dark-text"><b>{p.total}</b> {p.name}</span>)}</div>
        </section>
      )}
    </div>
  );
}

function Big({ label, value, hint, tone, bar, to }: { label: string; value: string; hint: string; tone?: "amber" | "green"; bar?: number; to?: string }) {
  const body = (
    <div className="h-full rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
      <div className="text-[13px] font-bold uppercase tracking-wide text-dark-text3">{label}</div>
      <div className={`mt-1 text-3xl font-bold tabular-nums ${tone === "amber" ? "text-amber-600 dark:text-amber-300" : tone === "green" ? "text-emerald-600 dark:text-emerald-300" : "text-dark-text"}`}>{value}</div>
      {bar !== undefined && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-dark-bg3"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${bar}%` }} /></div>}
      <div className="mt-1 text-[15px] text-dark-text3">{hint}</div>
    </div>
  );
  return to ? <Link to={to}>{body}</Link> : body;
}

function useProblems(source?: ProposalSource) {
  const range = useMemo(() => (source?.kind === "audit" && source.days ? rangeForDays(source.days) : null), [source]);
  const { data } = useGetPageQuery({ page: source?.page ?? "", start: range?.start, end: range?.end, params: source?.params }, { skip: !source });
  return useMemo(() => {
    if (!data || !source) return { data, problems: null as number | null };
    const tree = buildTree(data.rows);
    const audited = auditRows(tree, source.config);
    let n = 0;
    const walk = (r: TreeRow) => {
      n += (audited.get(r.id)?.findings ?? []).filter((f) => f.check.severity === "problem" && !f.check.key.startsWith("children-")).length;
      r.children.forEach(walk);
    };
    tree.forEach(walk);
    return { data, problems: n };
  }, [data, source]);
}

function DeptRow({ dept, board, tasks, autoKinds }: { dept: Dept; board?: BoardResponse; tasks: BoardTask[]; autoKinds: number }) {
  const { problems } = useProblems(dept.source);
  const { data: ws } = useGetWorkspaceQuery(dept.page);
  const bot = pageBot(board, dept.bot);
  const mine = tasks.filter((t) => pageOf(t) === dept.page);
  const open = mine.filter((t) => fixStage(t) !== "fixed");
  const byBot = open.filter((t) => t.bot_id).length;
  const stuck = mine.filter((t) => fixStage(t) === "stuck").length;
  const skills = ws?.skills ?? [];
  const live = skills.filter((s) => s.lastRun).length;
  // The ladder: how far this department is from running by itself.
  const proof = useFixProof(dept.source, tasks);
  // Step 5 is earned: fixes checked against live numbers, and none left that didn't work.
  const level = proof.proved > 0 && proof.failed === 0 && autoKinds > 0 ? 5 : autoKinds > 0 ? 4 : bot ? 3 : dept.source ? 2 : 1;
  return (
    <li className="grid items-center gap-3 px-4 py-3 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <Link to={`/v2/${dept.page}`} className="inline-flex items-center gap-1 text-[15px] font-semibold text-dark-text hover:text-dark-accent">{dept.title} <ExternalLink size={11} /></Link>
        <div className="flex items-center gap-1 text-[15px] text-dark-text3"><Bot size={12} /> {bot ? bot.name : "No bot yet"}</div>
      </div>
      <div className="flex items-center gap-1" title={LADDER.map((l, i) => `${i + 1} ${l}`).join(" → ")}>
        {LADDER.map((l, i) => (
          <span key={l} className={`grid h-6 w-6 place-items-center rounded-full text-[13px] font-bold ${i < level ? "bg-emerald-500 text-white" : "bg-dark-bg3 text-dark-text3"}`}>{i + 1}</span>
        ))}
      </div>
      <div className="text-[15px] text-dark-text2">
        <b className="text-dark-text">{LADDER[level - 1]}.</b> Next: {level === 5 ? "nothing; keep watching the proof." : level === 4 ? (proof.failed ? "send back the fixes that didn't work." : "get fixes finished so they can be proved.") : level === 3 ? "put the fixes you always approve on autopilot." : level === 2 ? "register its bot so approved fixes get done." : "turn its data into proposals."}
      </div>
      <div className="flex flex-wrap gap-1.5 text-[13px]">
        {problems !== null && <Chip tone={problems ? "red" : "green"}>{problems} problem{problems === 1 ? "" : "s"}</Chip>}
        <Chip>{open.length} open · {byBot} with bot</Chip>
        {stuck > 0 && <Chip tone="red">{stuck} stuck</Chip>}
        {autoKinds > 0 && <Chip tone="green">{autoKinds} autopilot</Chip>}
        {proof.proved > 0 && <Chip tone="green">{proof.proved} proved</Chip>}
        {proof.watching > 0 && <Chip>{proof.watching} watched</Chip>}
        {proof.failed > 0 && <Chip tone="red">{proof.failed} didn't work</Chip>}
        <Chip>{skills.length ? `${live}/${skills.length} skills run` : "no skills"}</Chip>
      </div>
    </li>
  );
}

function Chip({ children, tone }: { children: React.ReactNode; tone?: "red" | "green" }) {
  return <span className={`rounded-full px-2 py-0.5 font-semibold ${tone === "red" ? "bg-red-500/10 text-red-700 dark:text-red-300" : tone === "green" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-dark-bg3 text-dark-text2"}`}>{children}</span>;
}

/** Logins and access a department's bot still lacks (rows the page marks "Needs access"). */
function AccessGaps({ dept }: { dept: Dept }) {
  const { data } = useProblems(dept.source);
  const gaps = (data?.rows ?? []).filter((r) => /needs access/i.test(String(r.fields.state ?? "")));
  if (!gaps.length) return null;
  return (
    <li className="flex items-start gap-2 px-4 py-2.5">
      <KeyRound size={14} className="mt-0.5 shrink-0 text-dark-text3" />
      <span className="min-w-0 flex-1">
        <span className="text-dark-text">{dept.title} bot is missing {gaps.length} login{gaps.length === 1 ? "" : "s"}</span>
        <span className="block truncate text-[15px] text-dark-text3">{gaps.slice(0, 4).map((g) => g.title.replace(/^Access for the .*?:\s*/i, "")).join(" · ")}{gaps.length > 4 ? ` · +${gaps.length - 4} more` : ""}</span>
      </span>
      <Link to={`/v2/${dept.page}`} className="text-[15px] font-semibold text-dark-accent">Open</Link>
    </li>
  );
}
