import { PanelTitle } from "../products/PanelTitle";
import { FilterToolbar, TableControlsWorkspace } from "../custom-pages/Filters";
import { CustomDropdown } from "../ui/CustomDropdown";
import { useWorkspaceSubtabs } from "../../lib/workspaceSubtabs";
import { OrdersPageTitle } from "../orders/OrdersToolbar";
import { useContext } from "react";
import { MarketingFiltersContext, marketingToolbarDates } from "../marketingFilters";
import { request } from "../../lib/api";
import { useEffect, useMemo, useRef, useState } from "react";
import SeoSitemapsHealth from "./SeoSitemapsHealth";
import { useSearchParams } from "react-router-dom";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertOctagon, AlertTriangle, Asterisk, ChevronDown, Lightbulb, Gauge, Image as ImageIcon, Home, Layers, Lock, Map as MapIcon, Newspaper, FileText, PlayCircle, Search, ShoppingBag, Star, Tag,
  type LucideIcon,
} from "lucide-react";
import "../task_management/template.css"; // approved Option E look (scoped to .tm-e)
import PerformanceView from "./PerformanceView";
import KpiStrip from "./KpiStrip";
import PropertySwitcher from "./PropertySwitcher";
import {
  EnhancementView, ExperienceView, HttpsView, InsightsView, IssuesView, PagesView,
  type EnhancementType, type IssueRow, type PagesSummary,
} from "./InspectionReports";
import {
  Card, DataTable, ErrorNote, LinkButton, Loading, METRICS, PILL_TONES, fmtCompact, fmtDay, fmtInt, useConsoleData, type Row,
} from "./shared";

type View =
  | "overview" | "issues" | "insights" | "inspect" | "search" | "discover" | "news" | "pages" | "sitemaps" | "cwv" | "https"
  | "product" | "merchant" | "breadcrumbs" | "images" | "reviews" | "unparsable" | "video-rich";

// Hidden for now (data/graph reports; views are kept below, re-add to restore):
//   Insights, Performance > Search results / Discover / Google News, Experience > Core Web Vitals / HTTPS.
const NAV: { group?: string; items: { key: View; label: string; icon: LucideIcon }[] }[] = [
  {
    items: [
      { key: "overview", label: "Overview", icon: Home },
      { key: "issues", label: "Issues", icon: AlertOctagon },
      // { key: "inspect", label: "URL inspection", icon: Search }, // hidden: shows no issues
      { key: "pages", label: "Pages", icon: FileText },
      { key: "sitemaps", label: "Sitemaps", icon: MapIcon },
    ]
  },
  {
    group: "Shopping", items: [
      { key: "product", label: "Product snippets", icon: Tag },
      { key: "merchant", label: "Merchant listings", icon: ShoppingBag },
    ]
  },
  {
    group: "Enhancements", items: [
      { key: "breadcrumbs", label: "Breadcrumbs", icon: Layers },
      { key: "images", label: "Image Metadata", icon: ImageIcon },
      { key: "reviews", label: "Review snippets", icon: Star },
      { key: "unparsable", label: "Unparsable structured data", icon: AlertTriangle },
      { key: "video-rich", label: "Videos", icon: PlayCircle },
    ]
  },
];
const VIEWS = new Set<string>(NAV.flatMap(g => g.items.map(i => i.key)));

// Rich-result type names exactly as URL Inspection reports them.
const ENHANCEMENT: Partial<Record<View, string>> = {
  product: "Product snippets", merchant: "Merchant listings", breadcrumbs: "Breadcrumbs",
  images: "Image Metadata", reviews: "Review snippets", unparsable: "Unparsable structured data", "video-rich": "Videos",
};

interface Site { siteUrl: string; permissionLevel: string }
type InspectionSweep = { running: boolean; done?: number; total?: number; error?: string | null };

export default function SearchConsolePage() {
  const marketing = useContext(MarketingFiltersContext);
  const [params, setParams] = useSearchParams();
  const view = (VIEWS.has(params.get("view") ?? "") ? params.get("view") : "overview") as View;
  const issue = params.get("issue") ?? undefined;
  const go = (v: View, detail?: string) => setParams(p => {
    p.set("view", v);
    if (detail) p.set("issue", detail); else p.delete("issue");
    return p;
  });
  const inPanel = useWorkspaceSubtabs(NAV.flatMap(g => g.items.map(({ key, label }) => ({ key, label }))), view, key => go(key as View));
  const setIssue = (detail?: string) => go(view, detail);
  const openIssue = (r: IssueRow) => {
    if (r.view === "pages") go("pages", r.key);
    else if (r.view === "sitemaps") go("sitemaps");
    else {
      const target = (Object.keys(ENHANCEMENT) as View[]).find(k => ENHANCEMENT[k] === r.key);
      if (target) go(target, r.issue);
    }
  };

  const sites = useConsoleData<{ default: string; sites: Site[] }>("/seo-console/sites");
  const [picked, setPicked] = useState<string>("");
  // A clicked group menu stays pinned open until an outside click, Esc, or picking a report.
  const [pinned, setPinned] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!pinned) return;
    const away = (e: MouseEvent) => { if (!navRef.current?.contains(e.target as Node)) setPinned(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setPinned(null); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [pinned]);
  const site = picked || sites.data?.default || "sc-domain:thedressoutlet.com";
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState("");
  const refresh = async () => {
    setSyncing(true);
    setSyncNote("");
    try {
      let sweep = await request<InspectionSweep>("/seo-console/pages/sweep", { method: "POST" });
      if (!sweep.running && !sweep.error && !sweep.total) setSyncNote("Today's Google quota already used");
      while (sweep.running) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        sweep = (await request<{ summary: { sweep: InspectionSweep } }>("/seo-console/pages?limit=1", { cache: "no-store" })).summary.sweep;
        if (sweep.total) setSyncNote(`${sweep.done ?? 0}/${sweep.total} URLs`);
      }
      if (sweep.error) setSyncNote(sweep.error);
      else if (sweep.total) setSyncNote(`Synced ${sweep.done}/${sweep.total} URLs`);
    } catch (error) {
      setSyncNote((error as Error).message || "Sync failed");
    } finally {
      setSyncing(false);
      marketing?.refresh();
    }
  };

  return (
    <TableControlsWorkspace key={view} scope={`seo.${site}.${view}`} renderToolbar={controls => (
      <FilterToolbar {...controls}
        {...(marketing && marketingToolbarDates(marketing.start, marketing.end, marketing.setRange))}
        actions={syncNote && <span role="status" className="text-[11px] text-dark-text3">{syncNote}</span>}
        refresh={{ onRefresh: refresh, refreshing: syncing, busyLabel: "Syncing...", title: "Refresh Search Console URL inspections" }}
      />
    )}>
    <div className="tm-e w-full min-w-0 min-h-full space-y-4 bg-dark-bg p-3 sm:p-6">
      {/* Header + tabs: same layout as the Products page. */}
      <div className="relative z-40 space-y-4">
        <div className="flex flex-wrap items-center justify-start gap-3">
          <PropertySwitcher value={site} sites={sites.data?.sites ?? [{ siteUrl: site, permissionLevel: "" }]} onPick={setPicked} />
          <OrdersPageTitle><div>
            <PanelTitle className="text-xl font-bold text-dark-text">SEO</PanelTitle>
            <p className="mt-0.5 text-xs text-dark-text3">Search Console issues and affected URLs</p>
          </div></OrdersPageTitle>
        </div>
        {!inPanel && <>{/* Below lg the report list collapses into one grouped dropdown. */}
        <CustomDropdown value={view} onChange={value => go(value as View)} ariaLabel="Report" className="w-full lg:hidden" options={NAV.flatMap(group => group.items.map(item => ({ value: item.key, label: group.group ? `${group.group}: ${item.label}` : item.label })))} portal matchTriggerWidth />
        <nav ref={navRef} className="hidden gap-1 border-b border-dark-border lg:flex" aria-label="Search Console reports">
          {NAV.flatMap(g => g.group ? [g] : g.items.map(i => ({ group: undefined, items: [i] }))).map(g => {
            const on = g.items.some(i => i.key === view);
            const base = `inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-t-lg px-4 py-2 text-xs font-medium transition-colors duration-150 ${on ? "-mb-px border border-dark-border border-b-dark-bg2 bg-dark-bg2 text-dark-text" : "text-dark-text3 hover:text-dark-text2"}`;
            if (!g.group) {
              const item = g.items[0];
              return <button key={item.key} type="button" onClick={() => go(item.key)} className={base}>{item.label}</button>;
            }
            return (
              <div key={g.group} className="group relative">
                <button type="button" onClick={() => setPinned(p => (p === g.group ? null : g.group!))} className={base}
                  aria-haspopup="menu" aria-expanded={pinned === g.group}>
                  {g.group}<ChevronDown size={12} className="opacity-60 transition-transform group-hover:rotate-180" />
                </button>
                <div role="menu"
                  className={`tm-menu absolute left-0 top-full z-50 min-w-[230px] transition-all duration-150 ${pinned === g.group
                    ? "visible translate-y-0 opacity-100"
                    : "invisible translate-y-1 opacity-0 group-hover:visible group-hover:translate-y-0 group-hover:opacity-100"}`}>
                  {g.items.map(item => {
                    const active = item.key === view;
                    return (
                      <button key={item.key} type="button" role="menuitem" onClick={() => { go(item.key); setPinned(null); }}
                        className={`flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-[13px] transition-colors ${active ? "bg-dark-accent/10 font-medium text-dark-accent" : "text-dark-text hover:bg-dark-bg3"}`}>
                        <item.icon size={15} className={active ? "" : "text-dark-text3"} />{item.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav></>}
      </div>

      <main>
        <div className="space-y-4">
          {sites.error && <ErrorNote message={sites.error} />}
          {view === "overview" && <OverviewView site={site} go={go} />}
          {view === "sitemaps" && <SitemapsView site={site} />}
          {/* {view === "inspect" && <InspectView site={site} />} */}
          {view === "issues" && <IssuesView site={site} onOpen={openIssue} />}
          {view === "pages" && <PagesView key={site} site={site} issue={issue} onIssue={setIssue} />}
          {ENHANCEMENT[view] && <EnhancementView key={view} site={site} type={ENHANCEMENT[view]!} issue={issue} onIssue={setIssue} />}
        </div>
      </main>
    </div>
    </TableControlsWorkspace>
  );
}

// ── Overview ────────────────────────────────────────────────────────────────

interface OverviewData {
  start: string; end: string;
  web: { clicks: number; daily: (Row & { date: string })[] };
  discover: { clicks: number; daily: (Row & { date: string })[] };
  sitemaps: { count: number; pages: number; images: number; videos: number; errors: number; warnings: number };
  pages: PagesSummary;
  enhancements: EnhancementType[];
}

function OverviewView({ site, go }: { site: string; go: (v: View) => void }) {
  const { data, error, loading } = useConsoleData<OverviewData>(`/seo-console/overview?site=${encodeURIComponent(site)}`);
  if (error) return <ErrorNote message={error} />;
  const enhKeys = Object.keys(ENHANCEMENT) as View[];
  return (
    <>
      {/* Hidden: issues + URLs only for now.
      <KpiStrip site={site} go={go} />
      <Card title="Performance" action={<LinkButton onClick={() => go("search")}>Full report</LinkButton>}>
        {loading || !data ? <Loading /> : (
          <>
            <Legend color={METRICS.clicks.color} text={`${fmtInt(data.web.clicks)} total web search clicks`} />
            <ClicksChart rows={data.web.daily} />
          </>
        )}
      </Card>

      {data && data.discover.clicks >= 10 && (
        <Card title="Discover" tone={PILL_TONES[1]} action={<LinkButton onClick={() => go("discover")}>Full report</LinkButton>}>
          <Legend color={METRICS.clicks.color} text={`${fmtInt(data.discover.clicks)} total Discover clicks`} />
          <ClicksChart rows={data.discover.daily} />
        </Card>
      )}

      <Card title="Indexing" tone={PILL_TONES[5]} action={<LinkButton onClick={() => go("pages")}>Full report</LinkButton>}>
        {loading || !data ? <Loading h={80} /> : (
          <>
            <div className="grid grid-cols-2 gap-4 pt-2 sm:grid-cols-4">
              <Stat label="Not indexed pages" value={fmtInt(data.pages.not_indexed)} />
              <Stat label="Indexed pages" value={fmtInt(data.pages.indexed)} tone="good" />
              <Stat label="Sitemap pages" value={fmtInt(data.sitemaps.pages)} />
              <Stat label="Sitemap videos" value={fmtInt(data.sitemaps.videos)} />
            </div>
            <p className="pt-3 text-xs text-dark-text3">
              Indexing from {fmtInt(data.pages.inspected)} inspected URLs (grows by up to 2,000 per day).
            </p>
          </>
        )}
      </Card>

      <Card title="Experience" tone={PILL_TONES[2]} action={<LinkButton onClick={() => go("cwv")}>Core Web Vitals</LinkButton>}>
        {loading || !data ? <Loading h={60} /> : (
          <div className="grid grid-cols-2 gap-4 pt-2 sm:grid-cols-4">
            <Stat label="HTTPS URLs" value={fmtInt(data.pages.https.https)} tone="good" />
            <Stat label="Non-HTTPS URLs" value={fmtInt(data.pages.https.non_https)} tone={data.pages.https.non_https ? "bad" : undefined} />
          </div>
        )}
      </Card>
      */}

      <Card title="Shopping & enhancements" tone={PILL_TONES[3]} className="overflow-hidden">
        {loading || !data ? <Loading h={120} /> : (
          <div className="-mx-6 -mb-5">
            <DataTable tableId="enhancement-summary" title="Enhancements" updatedAt={data.pages.last_checked} rowKey={k => k} rows={enhKeys} onRowClick={k => go(k)} columns={[
              { key: "type", label: "Type", render: k => <span className="font-medium text-dark-text">{ENHANCEMENT[k]}</span> },
              { key: "valid", label: "Valid", width: 130, render: k => <span className="text-emerald-600 dark:text-emerald-400">{fmtInt(data.enhancements.find(x => x.type === ENHANCEMENT[k])?.valid ?? 0)}</span> },
              { key: "warning", label: "Warnings", width: 130, render: k => <span className="text-amber-600 dark:text-amber-400">{fmtInt(data.enhancements.find(x => x.type === ENHANCEMENT[k])?.warning ?? 0)}</span> },
              { key: "invalid", label: "Invalid", width: 130, render: k => <span className="text-red-600 dark:text-red-400">{fmtInt(data.enhancements.find(x => x.type === ENHANCEMENT[k])?.invalid ?? 0)}</span> },
            ]} />
          </div>
        )}
      </Card>
    </>
  );
}

function Legend({ color, text }: { color: string; text: string }) {
  return (
    <div className="flex items-center gap-2 pb-3 text-sm text-dark-text">
      <span className="h-[3px] w-4 rounded" style={{ background: color }} />{text}
    </div>
  );
}

function ClicksChart({ rows }: { rows: (Row & { date: string })[] }) {
  const color = METRICS.clicks.color;
  return (
    <ResponsiveContainer width="100%" height={240}>
      <AreaChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="sc-clicks" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.18} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="rgb(var(--border))" />
        <XAxis dataKey="date" tickFormatter={fmtDay} minTickGap={48} tickLine={false}
          tick={{ fontSize: 11, fill: "rgb(var(--text3))" }} axisLine={{ stroke: "rgb(var(--border))" }} />
        <YAxis width={40} tickLine={false} axisLine={false} tickFormatter={fmtCompact}
          tick={{ fontSize: 11, fill: "rgb(var(--text3))" }} />
        <Tooltip
          contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border))", borderRadius: 8, fontSize: 12 }}
          labelFormatter={(d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}
          formatter={(v: number) => [fmtInt(v), "Clicks"]} />
        <Area dataKey="clicks" stroke={color} strokeWidth={2} fill="url(#sc-clicks)" isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "bad" | "warn" | "good" }) {
  const color = tone === "bad" ? "text-red-600 dark:text-red-400" : tone === "warn" ? "text-amber-600 dark:text-amber-400"
    : tone === "good" ? "text-emerald-600 dark:text-emerald-400" : "text-dark-text";
  return (
    <div>
      <div className="text-xs text-dark-text3">{label}</div>
      <div className={`mt-1 text-2xl tabular-nums ${color}`}>{value}</div>
    </div>
  );
}

// ── Sitemaps ────────────────────────────────────────────────────────────────

interface SitemapRow {
  path: string; type: string; is_index: boolean; is_pending: boolean;
  last_submitted: string | null; last_downloaded: string | null;
  errors: number; warnings: number; pages: number; images: number; videos: number;
}

const fmtStamp = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—";

function SitemapsView({ site }: { site: string }) {
  const { data, error, loading } = useConsoleData<{ sitemaps: SitemapRow[] }>(`/seo-console/sitemaps?site=${encodeURIComponent(site)}`);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const rows = useMemo(() => (data?.sitemaps ?? []).filter(s => !needle || s.path.toLowerCase().includes(needle)), [data, needle]);
  const search = useMemo(() => ({ value: query, onChange: setQuery, placeholder: "Search sitemaps…" }), [query]);
  if (error) return <ErrorNote message={error} />;
  if (loading || !data) return <Loading h={180} />;
  return <SeoSitemapsHealth rows={rows} search={search} fetchedAt={null} refreshing={false} onRefresh={() => { }} />;
}

// ── URL inspection ──────────────────────────────────────────────────────────

interface Inspection {
  inspectionResultLink?: string;
  indexStatusResult?: {
    verdict?: string; coverageState?: string; robotsTxtState?: string; indexingState?: string;
    lastCrawlTime?: string; pageFetchState?: string; googleCanonical?: string; userCanonical?: string;
    crawledAs?: string; referringUrls?: string[]; sitemap?: string[];
  };
  richResultsResult?: { verdict?: string; detectedItems?: { richResultType: string; items: { name: string; issues?: { issueMessage: string; severity: string }[] }[] }[] };
}

function InspectView({ site }: { site: string }) {
  const [input, setInput] = useState("");
  const [url, setUrl] = useState("");
  const { data, error, loading } = useConsoleData<Inspection>(
    url ? `/seo-console/inspect?site=${encodeURIComponent(site)}&url=${encodeURIComponent(url)}` : null,
  );
  const idx = data?.indexStatusResult;
  const indexed = idx?.verdict === "PASS";

  return (
    <>
      <form onSubmit={e => { e.preventDefault(); setUrl(input.trim()); }}
        className="flex items-center gap-3 rounded-full border border-dark-border bg-dark-bg2 px-5 py-3 focus-within:border-dark-accent">
        <Search size={18} className="text-dark-text3" />
        <input value={input} onChange={e => setInput(e.target.value)} type="url" required
          placeholder={`Inspect any URL in "${site.replace(/^sc-domain:|^https?:\/\/|\/$/g, "")}"`}
          className="flex-1 bg-transparent text-sm text-dark-text outline-none placeholder:text-dark-text3" />
      </form>

      {error && <ErrorNote message={error} />}
      {loading && <Loading h={220} />}
      {idx && !loading && (
        <>
          <Card>
            <div className="flex items-start gap-4 pt-5">
              <span className={`mt-1 h-3 w-3 shrink-0 rounded-full ${indexed ? "bg-emerald-500" : "bg-dark-text3"}`} />
              <div>
                <div className="text-[19px] text-dark-text">{indexed ? "URL is on Google" : "URL is not on Google"}</div>
                <div className="mt-1 text-sm text-dark-text3">{idx.coverageState}</div>
                {data?.inspectionResultLink && (
                  <a href={data.inspectionResultLink} target="_blank" rel="noreferrer"
                    className="mt-2 inline-block text-sm font-medium text-dark-accent hover:underline">
                    Open in Search Console ›
                  </a>
                )}
              </div>
            </div>
          </Card>
          <Card title="Page indexing">
            <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
              {([
                ["Last crawl", idx.lastCrawlTime ? new Date(idx.lastCrawlTime).toLocaleString() : "—"],
                ["Crawled as", idx.crawledAs ?? "—"],
                ["Crawl allowed?", idx.robotsTxtState ?? "—"],
                ["Page fetch", idx.pageFetchState ?? "—"],
                ["Indexing allowed?", idx.indexingState ?? "—"],
                ["User-declared canonical", idx.userCanonical ?? "—"],
                ["Google-selected canonical", idx.googleCanonical ?? "—"],
                ["Sitemaps", idx.sitemap?.join(", ") || "—"],
              ] as const).map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-xs text-dark-text3">{k}</dt>
                  <dd className="truncate text-dark-text" title={v}>{v.replace(/_/g, " ")}</dd>
                </div>
              ))}
            </dl>
          </Card>
          {data?.richResultsResult?.detectedItems?.length ? (
            <Card title="Enhancements" tone={PILL_TONES[3]}>
              <ul className="divide-y divide-dark-border text-sm">
                {data.richResultsResult.detectedItems.map(d => {
                  const issues = d.items.flatMap(i => i.issues ?? []);
                  return (
                    <li key={d.richResultType} className="flex items-center justify-between py-2.5">
                      <span className="text-dark-text">{d.richResultType}</span>
                      <span className={issues.length ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}>
                        {issues.length ? `${issues.length} issue${issues.length > 1 ? "s" : ""}` : `${d.items.length} valid`}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ) : null}
        </>
      )}
    </>
  );
}
