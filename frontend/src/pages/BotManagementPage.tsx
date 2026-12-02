import { PanelTitle } from "../components/products/PanelTitle";
import { useMasterColumns } from "../components/table/useMasterColumns";
import { MasterFilterBarMount, MasterRowFilterMarker } from "../components/table/MasterTableFilters";
import { CustomCell as MasterColumnCell } from "../components/panelColumns/PanelColumnControls";
import { DASHBOARD_DATE_WINDOWS, FilterToolbar, PinnedColumnsDropdown, PinnedTableRow, useTableColumnPins } from "../components/custom-pages/Filters";
import { ColumnVisibilityMenu } from "../components/table/ColumnVisibilityMenu";
import { BotManagementSkeleton } from "../components/loading/BotManagementSkeleton";
import ColorableTable from "../components/table/ColorableTable";
import { ConfigurableRowModal } from "../components/data-workspace/ConfigurableRowModal";
import { useBotReportTaskTabs } from "../components/task_management/useBotReportTaskTabs";
import { createPortal } from "react-dom";
import FlyoutNavigation from "../components/FlyoutNavigation";
import NavigationPinButton from "../components/NavigationPinButton";
import { usePinnedNavigation } from "../hooks/usePinnedNavigation";
import { NAV_ROW_ACTIVE, NAV_ROW_IDLE } from "../lib/railTones";
import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Search, RefreshCw, ExternalLink, FileSpreadsheet, Clock3, ChevronLeft, ChevronRight, ChevronDown, Activity, Layers, ArrowUpDown, X, Rows3, AlignJustify } from "lucide-react";
import { request } from "../lib/api";
import { reportingDateRange } from "../lib/dateRange";
import "./botManagement.css";

type ActivityRow = { id: string; bot: string; skill: string; what: string; quantity: string; report_id: string | null; report_url: string; last_ran: string; last_updated: string };
const reportPeriods = [...DASHBOARD_DATE_WINDOWS, "12m"] as const;
type ReportPeriod = (typeof reportPeriods)[number];
const reportPeriodLabel = (period: ReportPeriod) => period === "12m" ? period : `${period}d`;
type SheetRows = { row_numbers?: number[]; undated_count?: number; date_column?: string | null; date_from?: string; date_to?: string; headers: string[]; rows: string[][]; has_more: boolean; first_row: number; column_limit: number };
const source = "https://docs.google.com/spreadsheets/d/1aHCnKT3Yxmd-U_9bBEHXdtWfr5Dp_ry9mzAMrgFVahM/edit#gid=157876218";

// Share requests across StrictMode mounts and skills using the same workbook.
// Memory only; discard cached data whenever the authenticated session changes.
const botDataCache = new Map<string, { data: unknown; expires: number; refreshVersion: number }>();
const botRequests = new Map<string, Promise<unknown>>();
let botCacheSession: string | null = null;
function readBotData<T>(path: string, refresh = 0): Promise<T> {
  const session = localStorage.getItem("tdo_token");
  if (session !== botCacheSession) {
    botDataCache.clear(); botRequests.clear(); botCacheSession = session;
  }
  const cached = botDataCache.get(path);
  if (cached && cached.expires > Date.now() && (!refresh || cached.refreshVersion === refresh)) return Promise.resolve(cached.data as T);
  const key = `${path}:${refresh}`;
  const pending = botRequests.get(key);
  if (pending) return pending as Promise<T>;
  const url = refresh ? `${path}${path.includes("?") ? "&" : "?"}refresh=true` : path;
  const work = request<T>(url).then(data => {
    if (botCacheSession === session) {
      if (botDataCache.size >= 100) botDataCache.delete(botDataCache.keys().next().value!);
      botDataCache.set(path, { data, expires: Date.now() + 60_000, refreshVersion: refresh });
    }
    return data;
  }).finally(() => { if (botRequests.get(key) === work) botRequests.delete(key); });
  botRequests.set(key, work);
  return work;
}

// Same tile palette as Task Management's spaces; each bot keeps a stable colour.
const BOT_COLORS = ["#7B68EE", "#F25C62", "#FDAB3D", "#00C875", "#0AA5A0", "#579BFC", "#A25DDC", "#64748B"];
const botColor = (bot: string) => BOT_COLORS[Array.from(bot).reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % BOT_COLORS.length];
const skillLabel = (value: string) =>value.replace(/^Job:\s*/i, "") || "Unnamed skill";

export default function BotManagementPage() {
  const { pinnedIds, togglePin, orderPinnedFirst } = usePinnedNavigation("bots.pinnedTabs");
  const mainRef = useRef<HTMLElement>(null);
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [selected, setSelected] = useState("");
  const [openBots, setOpenBots] = useState<Record<string, boolean>>({});
  const [worksheetTarget, setWorksheetTarget] = useState<HTMLDivElement | null>(null);
  const [pinToolbar, setPinToolbar] = useState<HTMLDivElement | null>(null);
  useEffect(() => { mainRef.current?.scrollTo({ top: 0 }); }, [selected]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [showSummary, setShowSummary] = useState(true);
  const [reportRange, setReportRange] = useState<ReportPeriod | { start: string; end: string }>(30);
  const now = new Date();
  const dates = typeof reportRange === "object" ? reportRange : reportingDateRange(reportRange, now);
  const activePeriod = typeof reportRange !== "object" ? reportRange : reportPeriods.find(period => {
    const preset = reportingDateRange(period, now);
    return preset.start === dates.start && preset.end === dates.end;
  });
  const rangeQuery = new URLSearchParams(typeof reportRange === "object" ? reportRange : { period: reportPeriodLabel(reportRange) }).toString();
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    readBotData<{ activities: ActivityRow[] }>("/bot-management", version).then(data => {
      if (controller.signal.aborted) return;
      setRows(data.activities);
      setSelected(old => data.activities.some(r => r.id === old) ? old : data.activities[0]?.id || "");
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [version]);
  const bots = useMemo(() => Array.from(new Set(rows.map(r => r.bot))), [rows]);
  const orderedBots = orderPinnedFirst(bots, bot => `bot:${bot}`);
  const active = rows.find(r => r.id === selected);
  const botSkills = rows.filter(row => row.bot === active?.bot);
  const visible = rows.filter(r => `${r.bot} ${r.skill}`.toLowerCase().includes(search.toLowerCase()));
  const skillSelector = active ? <label className="flex max-w-full items-center gap-2 text-xs text-dark-text2">
        <span className="font-semibold">Skills</span>
        <select aria-label={`Skills for ${active.bot}`} value={selected}
          onChange={event => {
            setSelected(event.target.value);
            setOpenBots(old => ({ ...old, [active.bot]: true }));
          }}
          className="input-field h-9 text-xs w-60 min-w-0 max-w-full cursor-pointer">
          {botSkills.map(row => <option key={row.id} value={row.id}>{skillLabel(row.skill)}</option>)}
        </select>
      </label> : null;
  return <div className="bot-management bm-workspace">
    <FlyoutNavigation label="Bot Management" hideRailWhenPinned defaultPinned rail={open => orderedBots.map(bot =>
      // Same letter tile and colour as the bot's row in the open panel.
      <button key={bot} type="button" title={bot} aria-label={`Open ${bot} skills`} aria-current={active?.bot === bot ? "page" : undefined}
        className={`mb-1 flex h-10 w-full items-center justify-center rounded-md focus-visible:ring-2 focus-visible:ring-dark-accent ${active?.bot === bot ? NAV_ROW_ACTIVE : NAV_ROW_IDLE}`}
        onClick={() => { setSearch(""); setOpenBots({ [bot]: true }); setSelected(rows.find(row => row.bot === bot)?.id || ""); open(); }}>
        <span className="bm-sp-tile" style={{ background: botColor(bot) }} aria-hidden>{bot.trim().charAt(0).toUpperCase() || "•"}</span>
      </button>
    )}>
      <label className="mb-2 flex w-full shrink-0 items-center gap-2 rounded-md border border-dark-border bg-dark-bg3/40 px-2.5 py-1.5 text-xs text-dark-text3 transition-colors duration-150 focus-within:border-dark-border2"><Search size={12} aria-hidden /><input aria-label="Search bots and skills" placeholder="Search..." value={search} onChange={e => setSearch(e.target.value)} className="min-w-0 flex-1 bg-transparent text-xs text-dark-text outline-none placeholder:text-dark-text3" /></label>
      <nav className="bm-skill-navigation" aria-label="Bot skills">
        {orderedBots.filter(bot => visible.some(r => r.bot === bot)).map(bot => {
          const isActive = active?.bot === bot;
          const open = search.trim() ? true : (openBots[bot] ?? false);
          const color = botColor(bot);
          const skills = orderPinnedFirst(visible.filter(r => r.bot === bot), row => `skill:${row.id}`);
          const toggle = () => setOpenBots(old => ({ ...old, [bot]: !open }));
          return <div className="bm-sp-space" key={bot}>
            {/* Same as Task Management's spaces: the tile turns into the fold arrow on hover. */}
            <div className={`bm-sp-row group ${isActive && !open ? "on tdo-nav-active" : ""}`}>
              <button type="button" className="bm-sp-lead" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${bot} skills`} onClick={toggle}>
                <span className="bm-sp-tile" style={{ background: color }} aria-hidden>{bot.trim().charAt(0).toUpperCase() || "•"}</span>
                <span className="bm-sp-arrow" aria-hidden>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
              </button>
              <button type="button" className="bm-sp-main" title={bot} aria-expanded={open}
                onClick={() => {
                  if (isActive || !skills.length) { toggle(); return; }
                  setSelected(skills[0].id); setOpenBots(old => ({ ...old, [bot]: true }));
                }}>
                <span className="bm-sp-label">{bot}</span>
                <span className="bm-sp-count">{skills.length}</span>
              </button>
              <span className="bm-sp-acts"><NavigationPinButton label={bot} pinned={pinnedIds.includes(`bot:${bot}`)} onClick={() => togglePin(`bot:${bot}`)} /></span>
            </div>
            <div className={`bm-sp-lists ${open ? "open" : ""}`}><div><div className="mb-1 ml-[18px] mt-0.5 flex flex-col gap-0.5 border-l border-dark-border pl-2">
              {skills.map(row => <div key={row.id} className="bm-skill-branch">
                <div className={`bm-sp-row bm-sp-child group ${selected === row.id ? "on tdo-nav-active" : ""}`}>
                  <button type="button" className="bm-sp-main" title={skillLabel(row.skill)} aria-current={selected === row.id ? "page" : undefined} tabIndex={open ? 0 : -1} onClick={() => setSelected(row.id)}>
                    <span className="bm-sp-label">{skillLabel(row.skill)}</span>
                  </button>
                  <span className="bm-sp-acts"><NavigationPinButton label={skillLabel(row.skill)} pinned={pinnedIds.includes(`skill:${row.id}`)} tabIndex={open ? 0 : -1} onClick={() => togglePin(`skill:${row.id}`)} /></span>
                </div>
                {selected === row.id && row.report_id && <div ref={setWorksheetTarget} />}
              </div>)}
            </div></div></div>
          </div>;
        })}
        {!loading && !error && !visible.length && <p className="bm-muted">No matching bots or skills.</p>}
      </nav>
      <a className="bm-tree-source" href={source} target="_blank" rel="noreferrer"><FileSpreadsheet size={13} />Staff Activity Report<ExternalLink size={11} /></a>
    </FlyoutNavigation>
    <main className="bm-main" ref={mainRef}>
      <div className="bm-topbar">
        <div className="bm-breadcrumb">Bot Management <ChevronRight size={13} /><span>{active?.bot || "Skills"}</span></div>
        <FilterToolbar
          pinned={<div ref={setPinToolbar} className="empty:hidden" />}
          presets={reportPeriods.map(period => {
            const label = reportPeriodLabel(period);
            return { key: label, label, active: activePeriod === period, onSelect: () => setReportRange(period) };
          })}
          dateRange={{ startDate: dates.start, endDate: dates.end, presetsInCalendar: true,
            onChange: (start, end) => setReportRange(start && end ? { start, end } : 30) }}
          refresh={{ onRefresh: () => setVersion(value => value + 1), disabled: loading }}
        />
      </div>
      {error && <div role="alert" className="bm-error">{error} <button onClick={() => setVersion(v => v + 1)}>Retry</button></div>}
      {loading && !rows.length ? <BotManagementSkeleton /> : active ? <div className="bm-skill-detail" key={active.id}>
        <header className="bm-detail-hero"><div className="bm-hero-title"><span className="bm-hero-icon"><Bot size={23} /></span><div><div className="bm-eyebrow">AUTOMATION WORKSPACE</div><PanelTitle>{skillLabel(active.skill)}</PanelTitle><p><Bot size={14} />{active.bot}<span className="bm-hero-divider" />Reported from Google Sheets</p></div></div><div className="bm-hero-actions">{skillSelector}<button className="bm-button" aria-expanded={showSummary} aria-controls="bot-run-summary" onClick={() => setShowSummary(value => !value)}><Layers size={14} />{showSummary ? "Hide summary" : "Show summary"}</button></div></header>
        <div className="bm-run-meta"><div><Clock3 size={17} /><span><small>LAST RAN</small><strong>{active.last_ran || "Not reported"}</strong></span></div><div><RefreshCw size={16} /><span><small>LAST UPDATED</small><strong>{active.last_updated || "Not reported"}</strong></span></div><div><FileSpreadsheet size={17} /><span><small>FULL REPORT</small><strong>{active.report_id ? "Workbook connected" : "No workbook linked"}</strong></span></div></div>
        <div id="bot-run-summary" hidden={!showSummary}>{showSummary && <div className="bm-detail-panels"><section className="bm-detail-panel"><header><span className="bm-panel-icon"><Activity size={18} /></span><div><h2>Work summary</h2><small>What this skill reported</small></div></header><SummaryText text={active.what || "No work summary reported yet."} /></section><section className="bm-detail-panel bm-output-panel"><header><span className="bm-panel-icon"><Layers size={18} /></span><div><h2>Reported results</h2><small>Results and quantities reported</small></div></header><ReportedResults text={active.quantity} /></section></div>}</div>
        {active.report_id ? <ReportViewer key={`${active.id}:${active.report_id}:${version}`} rangeQuery={rangeQuery} report={active} refresh={version} sidebarTarget={worksheetTarget} pinToolbar={pinToolbar} /> : <div className="bm-no-report"><FileSpreadsheet size={25} /><h2>No report linked yet</h2><p>A report will appear here when a sheet link is added for this skill.</p></div>}
      </div> : !error && <div className="bm-empty">No skills have been reported yet.</div>}
    </main>
  </div>;
}

function SummaryText({ text }: { text: string }) {
  const parts = text.split(/\n+|(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean);
  return <ul className="bm-summary-lines">{parts.map((part, i) => <li key={i}>{part.split(/(\b\d[\d,]*\b)/g).map((segment, j) => /^\d/.test(segment) ? <strong key={j}>{segment}</strong> : segment)}</li>)}</ul>;
}

function ReportedResults({ text }: { text: string }) {
  const value = (text || "").trim();
  if (/^\d+(?:[,.]\d+)*$/.test(value)) return <div className="bm-result-metric"><strong>{value}</strong><span>Reported quantity</span><small>As recorded in the activity report</small></div>;
  return <SummaryText text={value || "No quantity reported yet."} />;
}

function ReportCell({ value, header }: { value: string; header: string }) {
  if (!value) return <span className="bm-dash">-</span>;
  if (/^https:\/\//i.test(value)) return <a href={value} target="_blank" rel="noreferrer">Open link <ExternalLink size={12} /></a>;
  if (/^(true|false)$/i.test(value)) return <span className={`bm-value-badge ${value.toLowerCase() === "true" ? "green" : "neutral"}`}>{value.toLowerCase() === "true" ? "Yes" : "No"}</span>;
  if (/^(sent|approved|completed|done|ship as is|received|resolved|pending|waiting|stuck|blocked|out of stock|cancelled)$/i.test(value)) {
    const tone = /pending|waiting/i.test(value) ? "amber" : /stuck|blocked|out of stock|cancelled/i.test(value) ? "red" : "green";
    return <span className={`bm-value-badge ${tone}`}><i />{value}</span>;
  }
  if (/^-?\d+(?:[,.]\d+)*$/.test(value) && /qty|quantity|amount|balance|total|price/i.test(header)) return <span className={`bm-numeric ${Number(value.replace(/,/g, "")) === 0 ? "zero" : ""}`}>{value}</span>;
  if (/order|ticket|sku/i.test(header)) return <span className="bm-identifier">{value}</span>;
  return <span>{value}</span>;
}

const loadReportPopupContent = async () => ({ items: {} });
const rejectReportEdit = async () => { throw new Error("Report records are read-only."); };

function ReportRecordPopup({ title, reportId, gid, headers, row, sourceRow, position, count, onPrevious, onNext, onClose }: {
  title: string; reportId: string; gid: number; headers: string[]; row: string[]; sourceRow: number; position: number; count: number;
  onPrevious?: () => void; onNext?: () => void; onClose: () => void;
}) {
  const taskTabs = useBotReportTaskTabs({ reportId, gid, sourceRow, title: row[0] || title });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const dialog = () => document.querySelector<HTMLElement>(".bm-product-record-popup");
    const frame = requestAnimationFrame(() => {
      dialog()?.setAttribute("aria-label", "Report record details");
      dialog()?.querySelector<HTMLButtonElement>('[aria-label="Close modal"]')?.focus();
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !(event.target as Element | null)?.closest?.("[data-esc-local]")) { event.preventDefault(); closeRef.current(); }
      if (event.key !== "Tab") return;
      const controls = Array.from(dialog()?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') || [])
        .filter(element => element.getClientRects().length > 0);
      const first = controls[0], last = controls[controls.length - 1];
      if (first && last && (!dialog()?.contains(document.activeElement) || (event.shiftKey ? document.activeElement === first : document.activeElement === last))) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
  return <ConfigurableRowModal
    tabTitle={`Bot Management / ${title}`} recordTitle={row[0] || `${title} / Record ${position}`}
    row={{ _row_id: String(sourceRow) }} rows={[]} headers={headers}
    tabs={[]} extraTabs={taskTabs} extraTabAccent="indigo" columnColorRules={{}} canEdit={false} canConfigure={false}
    onSaveField={rejectReportEdit} onTabsChange={rejectReportEdit}
    onAddColumn={rejectReportEdit} onColumnColorRulesChange={rejectReportEdit}
    loadContent={loadReportPopupContent} onClose={onClose}
    productStyle collectionStyle showCollectionTags={false} showAddTool={false}
    contextLabel="Bot report" dialogClassName="bm-product-record-popup"
    rowPosition={position} rowCount={count} onPreviousRow={onPrevious} onNextRow={onNext}
    overviewContent={<div className="space-y-4">
      <section className="rounded-xl border border-dark-border bg-dark-bg2 p-5">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-dark-text3">Report detail</div>
        <h3 className="mt-2 text-lg font-bold text-slate-950 dark:text-dark-text">{title}</h3>
        <p className="mt-1 text-xs text-slate-500 dark:text-dark-text3">Source sheet row: {sourceRow}</p>
      </section>
      <div className="bm-row-inspector bm-record-popup">
        <dl>{headers.map((header, index) => {
          const value = String(row[index] ?? "");
          const [Icon, tone] = /link|sheet|file/i.test(header) ? [FileSpreadsheet, "green"] as const
            : /how many|quantity|result|total/i.test(header) ? [Layers, "amber"] as const
            : /what|summary|description/i.test(header) ? [Activity, "blue"] as const
            : /date|time|period|updated|last ran/i.test(header) ? [Clock3, "blue"] as const
            : [Bot, "violet"] as const;
          return <div key={index}><dt className="bm-record-field-label"><span className={`bm-record-field-icon ${tone}`}><Icon size={14} aria-hidden="true" /></span>{header}</dt><dd><ReportCell header={header} value={value} /></dd></div>;
        })}</dl>
      </div>
    </div>}
  />;
}

function ReportViewer({ report, refresh, sidebarTarget, pinToolbar, rangeQuery }: { rangeQuery: string; report: ActivityRow; refresh: number; sidebarTarget: HTMLDivElement | null; pinToolbar: HTMLDivElement | null }) {
  const [tabs, setTabs] = useState<{ id: number; title: string }[]>([]);
  const [tab, setTab] = useState<number | null>(null);
  const [data, setData] = useState<SheetRows | null>(null);
  const [offset, setOffset] = useState(0);
  const [previousRangeQuery, setPreviousRangeQuery] = useState(rangeQuery);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  // A sort is on a sheet column (its index) or on a column added on Master Template (its id, as text).
  const [sort, setSort] = useState<{ index: number | string; desc: boolean } | null>(null);
  const [hidden, setHidden] = useState<number[]>([]);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [pageSize, setPageSize] = useState(50);
  const [compact, setCompact] = useState(false);
  if (previousRangeQuery !== rangeQuery) {
    setPreviousRangeQuery(rangeQuery);
    setOffset(0);
    setExpanded(null);
  }
  const base = `/bot-management/reports/${report.report_id}`;
  useEffect(() => {
    const controller = new AbortController();
    setError(""); setLoading(true);
    readBotData<{ tabs: { id: number; title: string }[] }>(base).then(result => {
      if (controller.signal.aborted) return;
      setTabs(result.tabs); setTab(old => result.tabs.some(t => t.id === old) ? old : result.tabs[0]?.id ?? null);
      if (!result.tabs.length) setLoading(false);
    }).catch(e => { if (!controller.signal.aborted) { setError(e.message); setLoading(false); } });
    return () => controller.abort();
  }, [base, retry]);
  useEffect(() => {
    if (tab === null) return;
    const controller = new AbortController();
    setLoading(true); setError(""); setData(null);
    readBotData<SheetRows>(`${base}/${tab}?offset=${offset}&limit=${pageSize}&${rangeQuery}`, refresh + retry).then(result => { if (!controller.signal.aborted) setData(result); }).catch(e => { if (!controller.signal.aborted) setError(e.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [base, tab, offset, retry, pageSize, refresh, rangeQuery]);
  const filtered = (data?.rows || []).map((row, i) => ({ row, number: data?.row_numbers?.[i] ?? (data?.first_row || 1) + i })).filter(({ row }) => row.some(cell => String(cell).toLowerCase().includes(search.toLowerCase())));
  // Columns added on Master Template. A record is its row in its worksheet, so each report keeps its own values.
  const master = useMasterColumns("BotManagement-report");
  const masterRowId = (number: number) => `${report.report_id}:${tab}:${number}`;
  if (sort) {
    const sortIndex = sort.index;
    const valueOf = (item: { row: SheetRows["rows"][number]; number: number }) => String((typeof sortIndex === "number" ? item.row[sortIndex] : master.values[masterRowId(item.number)]?.[sortIndex]) ?? "");
    filtered.sort((a, b) => {
      const left = valueOf(a), right = valueOf(b);
      // In an added column, records with nothing filled in stay last in both directions.
      if (typeof sortIndex === "string" && (!left || !right)) return left ? -1 : right ? 1 : 0;
      return left.localeCompare(right, undefined, { numeric: true }) * (sort.desc ? -1 : 1);
    });
  }
  const columns = (data?.headers || []).map((label, index) => ({ label, index })).filter(c => !hidden.includes(c.index));
  const worksheetId = JSON.stringify([report.report_id, tab]);
  const pins = useTableColumnPins("bot-management.worksheetColumnPins", worksheetId, columns.map(({ label, index }) => ({ key: String(index), label })));
  const selectedRow = filtered.find(r => r.number === expanded);

  return <section className={`bm-report ${compact ? "bm-report-compact" : ""}`} id="bot-full-report">
    {pinToolbar && createPortal(<PinnedColumnsDropdown key={worksheetId} disabled={!columns.length} {...pins.menuProps} />, pinToolbar)}
    <header className="bm-report-heading"><div className="bm-report-title"><span className="bm-report-icon"><FileSpreadsheet size={20} /></span><div><div className="bm-eyebrow">FULL REPORT</div><h2>{tabs.find(t => t.id === tab)?.title || "Report worksheet"}</h2><p>Browse records and open their complete details.</p></div></div><a className="bm-button" href={`${report.report_url}${tab !== null ? `#gid=${tab}` : ""}`} target="_blank" rel="noreferrer">Open Google Sheet <ExternalLink size={14} /></a></header>
    {/* Sheets sit straight under the selected skill, and only when there is a choice to make; a lone sheet is already what the page shows. */}
    {sidebarTarget && tabs.length > 1 && createPortal(<div className="bm-sidebar-worksheets bm-worksheet-options">{tabs.map(t => <div key={t.id} className={`bm-sp-row bm-sp-sheet ${tab === t.id ? "on" : ""}`}><span className="bm-sp-lead bm-sp-static" aria-hidden><FileSpreadsheet size={13} /></span><button type="button" title={t.title} aria-current={tab === t.id ? "page" : undefined} className="bm-sp-main" onClick={() => { if (t.id === tab) return; setData(null); setLoading(true); setTab(t.id); setOffset(0); setSearch(""); setSort(null); setHidden([]); setExpanded(null); }}><span className="bm-sp-label">{t.title}</span></button></div>)}</div>, sidebarTarget)}
    <div className="bm-table-toolbar"><label className="bm-search"><Search size={15} /><input aria-label="Search loaded report rows" placeholder="Search report records..." value={search} onChange={e => setSearch(e.target.value)} />{search && <button type="button" className="bm-search-clear" aria-label="Clear report search" onClick={() => setSearch("")}><X size={13} /></button>}</label><span className="bm-row-count">{data ? `${filtered.length} records on this page` : "Loading records"}</span><div className="bm-density-control" role="group" aria-label="Table density"><button type="button" aria-pressed={!compact} title="Comfortable rows" aria-label="Comfortable rows" onClick={() => setCompact(false)}><Rows3 size={15} /></button><button type="button" aria-pressed={compact} title="Compact rows" aria-label="Compact rows" onClick={() => setCompact(true)}><AlignJustify size={15} /></button></div><ColumnVisibilityMenu menu={`bot-report:${data?.headers.join("|") || "empty"}`} columns={(data?.headers || []).map((label, index) => ({ key: String(index), label, locked: !hidden.includes(index) && columns.length === 1 }))} isVisible={key => !hidden.includes(Number(key))} onToggle={key => setHidden(old => old.includes(Number(key)) ? old.filter(n => n !== Number(key)) : [...old, Number(key)])} onReset={() => setHidden([])} onShowAll={() => setHidden([])} /></div>
    <MasterFilterBarMount bar={master.filter.bar} />
    {data && <div className="bm-table-hint">{data.date_column ? `Report dates: ${data.date_from} to ${data.date_to} ? ${data.date_column}` : "This worksheet has no date column; all records are shown."}{Boolean(data.date_column && data.undated_count) && ` ? ${data.undated_count} undated records are also included.`}</div>}
    <div className="bm-table-hint">Search and sort apply to this page. Click a row to open its details.{sort && <button type="button" className="bm-clear-sort" onClick={() => setSort(null)}>Clear sort <X size={11} /></button>}</div>
    {error ? <div role="alert" className="bm-error">{error} <button onClick={() => setRetry(r => r + 1)}>Retry</button></div> : loading ? <BotManagementSkeleton reportOnly /> : !filtered.length ? <div className="bm-empty">{search ? "No matching rows on this page." : "No report records in this date window."}</div> : <div className="bm-table-scroll bm-data-grid"><ColorableTable id="BotManagementPage-1"><table><thead><PinnedTableRow {...pins.rowProps}>{columns.map(({ label, index }) => <th key={index} aria-sort={sort?.index === index ? sort.desc ? "descending" : "ascending" : "none"}><button className={`bm-column-heading ${sort?.index === index ? "sorted" : ""}`} onClick={() => setSort(old => ({ index, desc: old?.index === index ? !old.desc : false }))}>{label}<ArrowUpDown size={12} /></button></th>)}{master.columns.map(column => <th key={`master:${column.id}`} scope="col" data-master-col={column.id} title="Added on Master Template" style={{ minWidth: 170 }} aria-sort={sort?.index === column.id ? sort.desc ? "descending" : "ascending" : "none"}><button className={`bm-column-heading ${sort?.index === column.id ? "sorted" : ""}`} onClick={() => setSort(old => ({ index: column.id, desc: old?.index === column.id ? !old.desc : false }))}>{column.label}<ArrowUpDown size={12} /></button></th>)}</PinnedTableRow></thead><tbody>{filtered.map(({ row, number }, displayIndex) => <PinnedTableRow {...pins.rowProps}
      key={number}
      className={`bm-clickable-row ${expanded === number ? "selected-row" : ""}`}
      tabIndex={0}
      aria-label={`Open record ${offset + displayIndex + 1} details`}
      aria-haspopup="dialog"
      onClick={event => {
        if ((event.target as Element).closest("a, button, input, select, textarea")) return;
        event.currentTarget.focus();
        setExpanded(number);
      }}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || !["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        setExpanded(number);
      }}
    >{columns.map(({ label, index }) => <td key={index}><div className="bm-data-cell"><div className="bm-cell-content" title={String(row[index] ?? "")}><ReportCell value={String(row[index] ?? "")} header={label} /></div></div></td>)}{master.columns.map(column => <td key={`master:${column.id}`} data-master-col={column.id} style={{ minWidth: 170 }}>
      <MasterColumnCell column={column} rowId={masterRowId(number)} value={master.values[masterRowId(number)]?.[column.id] || ""} canEdit={master.canEdit} onSave={master.setValue} onOptions={master.setOptions} />
    </td>)}{master.filter.bar ? <MasterRowFilterMarker hide={master.filter.active && !master.filter.matches(masterRowId(number))} /> : null}</PinnedTableRow>)}</tbody></table></ColorableTable></div>}
    <footer className="bm-pagination"><span>{data && filtered.length ? `Records ${offset + 1}-${offset + filtered.length}` : "No rows"}{sort ? " | Sorted on this page" : ""}</span><div><select aria-label="Rows per page" value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setOffset(0); setExpanded(null); }}><option value={25}>25 / page</option><option value={50}>50 / page</option><option value={100}>100 / page</option></select><button aria-label="Previous page" className="bm-button" disabled={offset === 0 || loading} onClick={() => { setOffset(v => Math.max(0, v - pageSize)); setExpanded(null); }}><ChevronLeft size={15} /></button><span className="bm-page-number">{Math.floor(offset / pageSize) + 1}</span><button aria-label="Next page" className="bm-button" disabled={!data?.has_more || loading} onClick={() => { setOffset(v => v + pageSize); setExpanded(null); }}><ChevronRight size={15} /></button></div></footer>
    {selectedRow && <ReportRecordPopup
      key={`${report.report_id}:${tab}:${selectedRow.number}`}
      reportId={report.report_id!} gid={tab!}
      title={tabs.find(t => t.id === tab)?.title || "Report worksheet"}
      headers={data?.headers || []} row={selectedRow.row} sourceRow={selectedRow.number}
      position={filtered.indexOf(selectedRow) + 1} count={filtered.length}
      onPrevious={filtered.indexOf(selectedRow) > 0 ? () => setExpanded(filtered[filtered.indexOf(selectedRow) - 1].number) : undefined}
      onNext={filtered.indexOf(selectedRow) < filtered.length - 1 ? () => setExpanded(filtered[filtered.indexOf(selectedRow) + 1].number) : undefined}
      onClose={() => setExpanded(null)}
    />}

  </section>;
}
