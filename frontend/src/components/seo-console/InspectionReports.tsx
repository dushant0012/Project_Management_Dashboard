import { useContext } from "react";
import { MarketingFiltersContext } from "../marketingFilters";
import { useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertCircle, AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, CheckCircle2, RefreshCw, Search } from "lucide-react";
import {
  Card, DataTable, ErrorNote, Loading, METRICS, PILL_TONES, Pagination, Pick, StatusTiles, SyncedAt, TitlePill, fmtCompact, fmtDay, fmtInt,
  useConsoleData, useHistory, type Row,
} from "./shared";
import { countryName } from "./countries";
import { ChoiceMenu, SearchBox } from "../task_management/ui";
import SeoIssuesHealth from "./SeoIssuesHealth";
import SeoPagesHealth from "./SeoPagesHealth";
import SeoEnhancementsHealth from "./SeoEnhancementsHealth";

// Search Console status colours (data colours, same in both themes).
export const GOOD = "#188038", NI = "#e37400", POOR = "#d93025", GREY = "#80868b";

export interface PagesSummary {
  inspected: number; indexed: number; not_indexed: number;
  reasons: { reason: string; pages: number }[];
  https: { https: number; non_https: number };
  quota: { used_today: number; limit: number };
  last_checked: string | null;
  sweep: { running: boolean; phase?: string; done?: number; total?: number; error?: string | null };
}
export interface EnhancementType { type: string; valid: number; warning: number; invalid: number }

const q = (site: string) => `site=${encodeURIComponent(site)}`;
const short = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "");
const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "Never";
const WEBSITE_CAUSE = /redirect|noindex|robots|canonical|404|4xx|5xx|soft|error|blocked/i;
const isErrorReason = (r: string) => /404|5xx|error|blocked|soft/i.test(r);

// ── Shared building blocks ──────────────────────────────────────────────────

export function SeverityPill({ level }: { level: "error" | "warning" | "valid" | "info" }) {
  const map = {
    error: { label: "Error", color: POOR, Icon: AlertCircle },
    warning: { label: "Warning", color: NI, Icon: AlertTriangle },
    valid: { label: "Valid", color: GOOD, Icon: CheckCircle2 },
    info: { label: "Not indexed", color: GREY, Icon: AlertCircle },
  }[level];
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium"
      style={{ color: map.color, background: `${map.color}1a` }}>
      <map.Icon size={12} />{map.label}
    </span>
  );
}

function TrendBars({ rows, series, active }: {
  rows: Record<string, number | string>[]; series: { key: string; color: string; label: string }[]; active: Record<string, boolean>;
}) {
  const shown = series.filter(s => active[s.key]);
  if (rows.length < 2) {
    return (
      <p className="flex items-center gap-2 rounded-md bg-dark-bg3/60 px-3 py-2 text-xs text-dark-text3">
        <RefreshCw size={12} />Daily trend starts building from today — {rows.length} day recorded so far.
      </p>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={200}>
      <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap={1}>
        <CartesianGrid vertical={false} stroke="rgb(var(--border))" />
        <XAxis dataKey="date" tickFormatter={fmtDay} minTickGap={40} tickLine={false}
          tick={{ fontSize: 11, fill: "rgb(var(--text3))" }} axisLine={{ stroke: "rgb(var(--border))" }} />
        <YAxis width={44} tickLine={false} axisLine={false} tickFormatter={fmtCompact} tick={{ fontSize: 11, fill: "rgb(var(--text3))" }} />
        <Tooltip cursor={{ fill: "rgb(var(--bg3))" }}
          contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border))", borderRadius: 6, fontSize: 12 }}
          labelFormatter={fmtDay} formatter={(v: number, k: string) => [fmtInt(v), series.find(s => s.key === k)?.label ?? k]} />
        {shown.map(s => <Bar key={s.key} dataKey={s.key} stackId="a" fill={s.color} isAnimationActive={false} />)}
      </BarChart>
    </ResponsiveContainer>
  );
}

function SweepNote({ s }: { s: PagesSummary }) {
  const sw = s.sweep;
  const used = Math.min(100, (s.quota.used_today / s.quota.limit) * 100);
  const stat = (label: string, value: string) => (
    <div className="min-w-0">
      <div className="text-[11px] text-dark-text3">{label}</div>
      <div className="truncate text-[15px] font-semibold tabular-nums text-dark-text">{value}</div>
    </div>
  );
  return (
    <div className="grid grid-cols-2 items-center gap-x-8 gap-y-3 rounded-md border border-dark-border bg-dark-bg2 px-5 py-3 md:grid-cols-[auto_auto_1fr_auto]">
      {stat("Inspected URLs", fmtInt(s.inspected))}
      {stat("Last update", s.last_checked ? new Date(s.last_checked).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—")}
      <div className="col-span-2 min-w-0 md:col-span-1">
        <div className="flex items-center justify-between text-[11px] text-dark-text3">
          <span>Today's inspections</span>
          <span className="tabular-nums">{fmtInt(s.quota.used_today)} / {fmtInt(s.quota.limit)}</span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-dark-bg3">
          <div className="h-full rounded-full bg-dark-accent transition-all duration-500" style={{ width: `${used}%` }} />
        </div>
      </div>
      <div className="col-span-2 flex justify-end md:col-span-1">
        {sw.running ? (
          <span className="tm-chip !h-7 !text-[12px]">
            <RefreshCw size={12} className="animate-spin" />
            {sw.phase === "inspecting" ? `Inspecting ${fmtInt(sw.done ?? 0)} / ${fmtInt(sw.total ?? 0)}` : "Collecting URLs"}
          </span>
        ) : sw.error ? (
          <span className="tm-gchip" style={{ ["--c" as string]: POOR }}>{sw.error}</span>
        ) : (
          <span className="tm-gchip" style={{ ["--c" as string]: GOOD }}><CheckCircle2 size={12} />Up to date</span>
        )}
      </div>
    </div>
  );
}

function Breadcrumb({ root, leaf, onBack }: { root: string; leaf: string; onBack: () => void }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <button type="button" onClick={onBack} aria-label={`Back to ${root}`}
        className="cursor-pointer rounded-md p-1 text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3">
        <ArrowLeft size={16} />
      </button>
      <button type="button" onClick={onBack} className="cursor-pointer text-dark-text2 hover:underline">{root}</button>
      <span className="text-dark-text3">›</span>
      <span className="truncate font-medium text-dark-text">{leaf}</span>
    </div>
  );
}

function SectionTitle({ icon, title, sub, tone = PILL_TONES[0] }: { icon: React.ReactNode; title: string; sub: string; tone?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h2><TitlePill tone={tone}><span className="inline-flex items-center gap-1.5">{icon}{title}</span></TitlePill></h2>
      <p className="text-xs text-dark-text3">{sub}</p>
    </div>
  );
}

// ── Pages (page indexing) ───────────────────────────────────────────────────

interface PageRow {
  url: string; verdict: string | null; coverage: string | null; last_crawl: string | null;
  crawled_as: string | null; google_canonical: string | null; user_canonical: string | null;
}

export function PagesView({ site, issue, onIssue }: { site: string; issue?: string; onIssue: (i?: string) => void }) {
  const [search, setSearch] = useState("");
  const [section, setSection] = useState("");
  // Reasons come with the summary; pages are only needed once a reason is picked (not paged: the first 200 examples).
  const params = new URLSearchParams({ site, offset: "0", limit: issue ? "200" : "1" });
  if (issue) { params.set("reason", issue); if (search) params.set("q", search); }
  if (section) params.set("section", section);
  const { data, error } = useConsoleData<{ summary: PagesSummary; total: number; rows: PageRow[] }>(`/seo-console/pages?${params}`);
  // Keep the last answer while a new search or section loads, so the board (and the search box) stays mounted.
  const last = useRef(data);
  if (data) last.current = data;
  const shown = data ?? last.current;
  const s = shown?.summary;
  const reasons = useMemo(() => (s?.reasons ?? []).filter(r => issue || !search || r.reason.toLowerCase().includes(search.toLowerCase())), [s, issue, search]);

  if (error) return <ErrorNote message={error} />;
  if (!s) return <Loading h={360} />;
  const toolbar = (
    <ChoiceMenu label="Section" value={section || "all"} options={["all", "products", "collections", "blogs", "pages"] as const}
      onPick={v => setSection(v === "all" ? "" : v)}
      render={v => <span className="tm-srcopt">{v === "all" ? "All sections" : v[0].toUpperCase() + v.slice(1)}</span>} />
  );
  return (
    <>
      {s.sweep.error && <ErrorNote message={s.sweep.error} />}
      <SeoPagesHealth reasons={reasons} pages={issue ? shown!.rows : []} issue={issue} indexed={s.indexed} fetchedAt={s.last_checked} toolbar={toolbar}
        search={{ value: search, onChange: setSearch, placeholder: issue ? "Filter URL" : "Search reasons" }}
        onIssue={r => onIssue(r)} onBack={() => { onIssue(undefined); setSearch(""); }} />
    </>
  );
}


// ── HTTPS ───────────────────────────────────────────────────────────────────

export function HttpsView({ site }: { site: string }) {
  const { data, error } = useConsoleData<{ summary: PagesSummary }>(`/seo-console/pages?${q(site)}&limit=1`);
  const hist = useHistory(site, "https");
  const [active, setActive] = useState<Record<string, boolean>>({ non_https: true, https: true });
  if (error) return <ErrorNote message={error} />;
  if (!data) return <Loading h={260} />;
  const s = data.summary;
  return (
    <>
      <SweepNote s={s} />
      <Card>
        <div className="space-y-4 pt-5">
          <StatusTiles active={active} onToggle={k => setActive(a => ({ ...a, [k]: !a[k] }))} tiles={[
            { key: "non_https", label: "Non-HTTPS URLs", value: s.https.non_https, color: POOR, note: s.https.non_https ? "Needs fixing" : "No critical issues" },
            { key: "https", label: "HTTPS URLs", value: s.https.https, color: GOOD },
          ]} />
          <TrendBars rows={hist.data?.rows ?? []} active={active} series={[
            { key: "https", color: GOOD, label: "HTTPS URLs" }, { key: "non_https", color: POOR, label: "Non-HTTPS URLs" }]} />
        </div>
      </Card>
      {!s.https.non_https && (
        <Card><div className="py-8 text-center"><CheckCircle2 className="mx-auto" color={GOOD} /><p className="mt-2 text-dark-text">Good job!</p>
          <p className="text-xs text-dark-text3">No non-HTTPS indexed pages detected.</p></div></Card>
      )}
    </>
  );
}

// ── Core Web Vitals ─────────────────────────────────────────────────────────

interface CwvMetric { p75: number | string | null; good: number; ni: number; poor: number }
interface CwvDevice { metrics: Record<string, CwvMetric>; trend: Record<string, { date: string; p75: number; good: number | null }[]> }
interface CwvData { configured: boolean; origin?: string; mobile?: CwvDevice; desktop?: CwvDevice; synced_at?: string }

const CWV: { key: string; label: string; unit: (v: number) => string; core: boolean }[] = [
  { key: "largest_contentful_paint", label: "LCP · Largest Contentful Paint", unit: v => `${(v / 1000).toFixed(1)} s`, core: true },
  { key: "interaction_to_next_paint", label: "INP · Interaction to Next Paint", unit: v => `${Math.round(v)} ms`, core: true },
  { key: "cumulative_layout_shift", label: "CLS · Cumulative Layout Shift", unit: v => Number(v).toFixed(2), core: true },
  { key: "first_contentful_paint", label: "FCP · First Contentful Paint", unit: v => `${(v / 1000).toFixed(1)} s`, core: false },
  { key: "experimental_time_to_first_byte", label: "TTFB · Time to First Byte", unit: v => `${(v / 1000).toFixed(2)} s`, core: false },
];

export function ExperienceView({ site }: { site: string }) {
  const { data, error } = useConsoleData<CwvData>(`/seo-console/experience?${q(site)}`);
  const [device, setDevice] = useState<"mobile" | "desktop">("mobile");
  if (error) return <ErrorNote message={error} />;
  if (!data) return <Loading h={320} />;
  if (!data.configured) {
    return (
      <Card tone={PILL_TONES[2]} title="Core Web Vitals">
        <p className="max-w-2xl text-sm leading-relaxed text-dark-text2">
          Core Web Vitals come from the Chrome UX Report API, which needs a Google API key.
          In Google Cloud (project “My First Project”) enable <b>Chrome UX Report API</b>, create an API key under
          APIs &amp; Services → Credentials, and save it as <code className="rounded bg-dark-bg3 px-1">backend/seo_console_api_key.txt</code>.
        </p>
      </Card>
    );
  }
  const d = data[device];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {(["mobile", "desktop"] as const).map(k => (
          <button key={k} type="button" onClick={() => setDevice(k)}
            className={`cursor-pointer rounded-full border px-4 py-1.5 text-[13px] capitalize transition-colors duration-150 ${device === k ? "border-dark-accent bg-dark-accent/10 text-dark-accent" : "border-dark-border text-dark-text2 hover:bg-dark-bg3"}`}>
            {k}
          </button>
        ))}
        <span className="ml-auto text-xs text-dark-text3">Chrome UX report · {data.origin}</span>
        <SyncedAt at={data.synced_at} />
      </div>
      {!d || !Object.keys(d.metrics).length ? (
        <Card><p className="pt-5 text-sm text-dark-text3">Not enough Chrome usage data for {device}.</p></Card>
      ) : CWV.filter(m => d.metrics[m.key]).map(m => {
        const v = d.metrics[m.key];
        const status = v.good >= 0.75 ? "Good" : v.poor > 0.25 ? "Poor" : "Needs improvement";
        const color = status === "Good" ? GOOD : status === "Poor" ? POOR : NI;
        return (
          <Card key={m.key}>
            <div className="grid gap-6 pt-5 lg:grid-cols-[320px_1fr]">
              <div>
                <div className="text-[13px] text-dark-text2">{m.label}{m.core && <span className="ml-2 rounded bg-dark-bg3 px-1.5 py-0.5 text-[10px] text-dark-text3">Core</span>}</div>
                <div className="mt-2 flex items-baseline gap-3">
                  <span className="text-[28px] tabular-nums text-dark-text">{m.unit(Number(v.p75))}</span>
                  <span className="text-sm font-medium" style={{ color }}>{status}</span>
                </div>
                <div className="mt-3 flex h-2 overflow-hidden rounded-full">
                  <div style={{ width: `${v.good * 100}%`, background: GOOD }} />
                  <div style={{ width: `${v.ni * 100}%`, background: NI }} />
                  <div style={{ width: `${v.poor * 100}%`, background: POOR }} />
                </div>
                <div className="mt-1.5 flex justify-between text-[11px] tabular-nums text-dark-text3">
                  <span>Good {(v.good * 100).toFixed(0)}%</span><span>NI {(v.ni * 100).toFixed(0)}%</span><span>Poor {(v.poor * 100).toFixed(0)}%</span>
                </div>
              </div>
              <ResponsiveContainer width="100%" height={140}>
                <LineChart data={d.trend[m.key] ?? []} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} stroke="rgb(var(--border))" />
                  <XAxis dataKey="date" tickFormatter={fmtDay} minTickGap={40} tickLine={false}
                    tick={{ fontSize: 11, fill: "rgb(var(--text3))" }} axisLine={{ stroke: "rgb(var(--border))" }} />
                  <YAxis width={64} tickLine={false} axisLine={false} tickCount={4}
                    tickFormatter={val => (m.key === "cumulative_layout_shift" ? Number(val).toFixed(3) : m.unit(val))}
                    tick={{ fontSize: 11, fill: "rgb(var(--text3))" }} />
                  <Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border))", borderRadius: 6, fontSize: 12 }}
                    labelFormatter={fmtDay} formatter={(val: number) => [m.unit(val), "p75"]} />
                  <Line dataKey="p75" stroke={color} strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Card>
        );
      })}
    </>
  );
}

// ── Enhancements & Shopping (rich results) ──────────────────────────────────

interface EnhancementData {
  types: EnhancementType[];
  issues: Record<string, { message: string; severity: string; items: number }[]>;
  appearance: Row[];
  inspected: number; start: string; end: string; synced_at?: string;
}
interface ExampleRow { url: string; last_crawl: string | null; status: "error" | "warning" | "valid"; issues: number }

const APPEARANCE: Record<string, string> = {
  "Product snippets": "PRODUCT_SNIPPETS", "Merchant listings": "MERCHANT_LISTINGS", "Review snippets": "REVIEW_SNIPPET",
};

export function EnhancementView({ site, type, issue, onIssue }: {
  site: string; type: string; issue?: string; onIssue: (i?: string) => void;
}) {
  const { data, error } = useConsoleData<EnhancementData>(`/seo-console/enhancements?${q(site)}`);
  const exParams = new URLSearchParams({ site, type, limit: "500" });
  if (issue) exParams.set("message", issue);
  const examples = useConsoleData<{ rows: ExampleRow[] }>(`/seo-console/enhancements/examples?${exParams}`);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "invalid" | "warning" | "valid">("all");
  const needle = search.trim().toLowerCase();
  const exRows = useMemo(() => (examples.data?.rows ?? []).filter(r =>
    (status === "all" || (r.status === "error" ? "invalid" : r.status) === status) && (!needle || r.url.toLowerCase().includes(needle))), [examples.data, status, needle]);
  const all = data?.issues[type] ?? [];
  const issues = useMemo(() => all.filter(i =>
    (status === "all" || (status === "invalid" ? i.severity === "ERROR" : status === "warning" && i.severity !== "ERROR")) &&
    (!needle || i.message.toLowerCase().includes(needle))), [all, status, needle]);
  if (error) return <ErrorNote message={error} />;
  if (!data) return <Loading h={300} />;
  const t = data.types.find(x => x.type === type) ?? { type, valid: 0, warning: 0, invalid: 0 };
  const toolbar = (
    <ChoiceMenu label="Status" value={status} options={["all", "invalid", "warning", "valid"] as const} onPick={setStatus}
      render={v => <span className="tm-srcopt">{v === "all" ? "All statuses" : v === "invalid" ? "Invalid" : v === "warning" ? "Warning" : "Valid"}</span>} />
  );
  return <SeoEnhancementsHealth type={type} issues={issues} examples={exRows} issue={issue} counts={{ invalid: t.invalid, warning: t.warning, valid: t.valid }}
    fetchedAt={data.synced_at ?? null} toolbar={toolbar} search={{ value: search, onChange: setSearch, placeholder: "Search issues or URLs" }}
    onIssue={m => onIssue(m)} onBack={() => onIssue(undefined)} />;
}


// ── Issues: every error and warning in one place ────────────────────────────

export interface IssueRow { report: string; view: string; issue: string; severity: "error" | "warning"; items: number; key: string }

export function IssuesView({ site, onOpen }: { site: string; onOpen: (row: IssueRow) => void }) {
  const { data, error } = useConsoleData<{ rows: IssueRow[]; inspected: number; last_checked: string | null }>(`/seo-console/issues?${q(site)}`);
  const [severity, setSeverity] = useState<"all" | "error" | "warning">("all");
  const [report, setReport] = useState("");
  const [search, setSearch] = useState("");
  const rows = useMemo(() => (data?.rows ?? []).filter(r =>
    (severity === "all" || r.severity === severity) && (!report || r.report === report) &&
    (!search || r.issue.toLowerCase().includes(search.toLowerCase()))), [data, severity, report, search]);
  if (error) return <ErrorNote message={error} />;
  if (!data) return <Loading h={320} />;
  const reports = [...new Set(data.rows.map(r => r.report))].sort();
  const toolbar = (
    <>
      <ChoiceMenu label="Severity" value={severity} options={["all", "error", "warning"] as const} onPick={setSeverity}
        render={v => <span className="tm-srcopt">{v === "all" ? "All severities" : v === "error" ? "Errors" : "Warnings"}</span>} />
      <ChoiceMenu label="Report" value={report} options={["", ...reports]} onPick={setReport}
        render={v => <span className="tm-srcopt">{v || "All reports"}</span>} />
    </>
  );
  return <SeoIssuesHealth rows={rows} onOpen={onOpen} fetchedAt={data.last_checked} toolbar={toolbar}
    search={{ value: search, onChange: setSearch, placeholder: "Search issues" }} />;
}


// ── Insights ────────────────────────────────────────────────────────────────

interface Mover extends Row { page: string; previous_clicks: number; change: number }
interface InsightsData {
  start: string; end: string; totals: Row; previous_totals: Row;
  countries: Row[]; branded: { branded: number; non_branded: number };
  top: Mover[]; trending_up: Mover[]; trending_down: Mover[]; appearance: Row[]; synced_at?: string;
}

function Change({ cur, prev }: { cur: number; prev: number }) {
  if (!prev) return null;
  const pct = ((cur - prev) / prev) * 100;
  const Icon = pct >= 0 ? ArrowUp : ArrowDown;
  return <span className={`inline-flex items-center text-xs tabular-nums ${pct >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}><Icon size={12} />{Math.abs(pct).toFixed(0)}%</span>;
}

export function InsightsView({ site }: { site: string }) {
  const marketing = useContext(MarketingFiltersContext);
  const { data, error } = useConsoleData<InsightsData>(`/seo-console/insights?${q(site)}`);
  const [tab, setTab] = useState<"top" | "trending_up" | "trending_down">("top");
  if (error) return <ErrorNote message={error} />;
  if (!data) return <Loading h={400} />;
  const total = data.totals.clicks || 1;
  const brandPct = (data.branded.branded / total) * 100;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 text-xs text-dark-text3">
        <span className="rounded-full border border-dark-border px-3 py-1 text-dark-text2">{marketing ? `${marketing.start} to ${marketing.end}` : "Last 28 days"}</span>
        <span>{fmtDay(data.start)} – {fmtDay(data.end)}</span>
        <span className="ml-auto"><SyncedAt at={data.synced_at} /></span>
      </div>
      <Card>
        <div className="grid grid-cols-1 gap-6 pt-5 sm:grid-cols-2">
          {(["clicks", "impressions"] as const).map(k => (
            <div key={k}>
              <div className="text-xs" style={{ color: METRICS[k].color }}>{k === "clicks" ? "Clicks" : "Impressions"}</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-[30px] tabular-nums text-dark-text">{fmtCompact(data.totals[k])}</span>
                <Change cur={data.totals[k]} prev={data.previous_totals[k]} />
              </div>
            </div>
          ))}
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card tone={PILL_TONES[0]} title="Your content" className="overflow-hidden xl:col-span-2">
          <div className="-mx-6 flex gap-1 border-b border-dark-border px-4">
            {([["top", "Top"], ["trending_up", "Trending up"], ["trending_down", "Trending down"]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setTab(k)}
                className={`cursor-pointer border-b-2 px-4 py-2.5 text-[13px] font-medium transition-colors duration-150 ${tab === k ? "border-dark-accent text-dark-accent" : "border-transparent text-dark-text3 hover:text-dark-text"}`}>{l}</button>
            ))}
          </div>
          <div className="-mx-6 -mb-5">
            <DataTable tableId={`insights-${tab}`} title="Insights" rowKey={r => r.page} rows={data[tab].slice(0, 25)} maxHeight={520} columns={[
              { key: "page", label: "Page", render: r => (
                <a href={r.page} target="_blank" rel="noreferrer" title={r.page}
                  className="block max-w-[50vw] truncate text-dark-text hover:underline lg:max-w-[440px]">{short(r.page)}</a>) },
              { key: "change", label: "Change", width: 110, render: r => <Change cur={r.clicks} prev={r.previous_clicks} /> },
              { key: "clicks", label: "Clicks", width: 110, render: r => <span className="text-dark-text">{fmtInt(r.clicks)}</span> },
            ]} />
          </div>
        </Card>
        <div className="space-y-4">
          <Card tone={PILL_TONES[4]} title="Top countries">
            <ul className="space-y-2.5">
              {data.countries.slice(0, 6).map(c => {
                const pct = (c.clicks / total) * 100;
                return (
                  <li key={String(c.country)} className="grid grid-cols-[1fr_auto] items-center gap-x-3 text-[13px]">
                    <span className="truncate text-dark-text">{countryName(String(c.country))}</span>
                    <span className="tabular-nums text-dark-text2">{pct < 1 ? "<1" : pct.toFixed(0)}%</span>
                    <span className="col-span-2 h-1.5 overflow-hidden rounded-full bg-dark-bg3">
                      <span className="block h-full rounded-full" style={{ width: `${Math.max(pct, 1)}%`, background: METRICS.clicks.color }} />
                    </span>
                  </li>
                );
              })}
            </ul>
          </Card>
          <Card tone={PILL_TONES[1]} title="Branded traffic">
            <div className="space-y-2 text-[13px]">
              {[["Branded", brandPct], ["Non-branded", 100 - brandPct]].map(([l, p]) => (
                <div key={l as string}>
                  <div className="flex justify-between"><span className="text-dark-text">{l}</span><span className="tabular-nums text-dark-text2">{(p as number).toFixed(0)}%</span></div>
                  <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-dark-bg3">
                    <span className="block h-full rounded-full" style={{ width: `${p}%`, background: METRICS.impressions.color }} />
                  </span>
                </div>
              ))}
            </div>
          </Card>
          <Card tone={PILL_TONES[2]} title="Search appearance">
            <ul className="space-y-1.5 text-[13px]">
              {data.appearance.map(a => (
                <li key={String(a.searchAppearance)} className="flex justify-between gap-3">
                  <span className="truncate text-dark-text">{String(a.searchAppearance).replace(/_/g, " ").toLowerCase().replace(/^\w/, c => c.toUpperCase())}</span>
                  <span className="tabular-nums text-dark-text2">{fmtCompact(a.clicks)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
