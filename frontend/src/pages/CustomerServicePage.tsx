import { PanelTitle } from "../components/products/PanelTitle";
import { FilterToolbar, calendarDateFilters, RefreshButton } from "../components/custom-pages/Filters";
import { daysAgoISO, todayISO } from "../lib/dateRange";
import ColorableTable from "../components/table/ColorableTable";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { OrdersToolbar as SupportToolbar, OrdersPageTitle as SupportPageTitle } from "../components/orders/OrdersToolbar";
import { lazy, useCallback, useEffect, useState, useMemo } from "react";
import type { SectionAccess } from "../types";
import { api } from "../lib/api";
import { PageLoadError } from "../components/ui/PageLoader";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { LazyPane } from "../lib/lazyPane";

const CsInsightsDashboard = lazy(() => import("../components/sop/CsInsightsDashboard"));
const MissedCallsPage = lazy(() => import("./MissedCallsPage"));
const FreshdeskInbox = lazy(() => import("../components/sop/FreshdeskInbox"));
import TicketLogTable from "../components/sop/TicketLogTable";
import {
  RefreshCw, Users, Clock, CheckCircle2, AlertCircle, MessageSquare,
  TrendingUp, BarChart2, Headphones,
  ShoppingBag, Mail, ExternalLink, X, ChevronDown,
  ArrowUp, ArrowDown, Settings, Table2, PhoneMissed, ShieldAlert
} from "lucide-react";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";


interface Props {
  auth: {
    canView: (s: string) => boolean;
    canEdit?: (s: string) => boolean;
    canSubViewCustomerServiceOverview?: (s: string) => boolean;
    user?: { role: string } | null;
    sections?: SectionAccess | null;
  };
}

type OverviewResp = Awaited<ReturnType<typeof api.csOverview>>;
type EmployeesResp = Awaited<ReturnType<typeof api.csEmployees>>;
type AnalyticsResp = Awaited<ReturnType<typeof api.csAnalytics>>;

type TabKey = "service" | "inbox" | "overview" | "missed_calls" | "connection_sheet" | "connection";

const TAB_LABELS: Record<TabKey, string> = {
  service: "Summary",
  inbox: "Inbox",
  overview: "Overview",
  missed_calls: "Missed Calls",
  connection_sheet: "Connection Sheet",
  connection: "Connection",
};


// ── presets ────────────────────────────────────────────────────
const PRESETS = [
  { label: "7d", days: 7 },
  { label: "14d", days: 14 },
  { label: "30d", days: 30 },
  { label: "60d", days: 60 },
  { label: "90d", days: 90 },
];



// ── helpers ───────────────────────────────────────────────────

function fmtSecs(s: number | null): string {
  if (s === null || s === undefined) return "—";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  // Show "May 26, 2:30 PM" — short and unambiguous
  try {
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit",
    });
  } catch { return iso.slice(0, 16); }
}

/** Safely coerce an AI-returned value to a number. Claude sometimes returns
 *  these fields as strings (e.g. "8.5") instead of numbers — `.toFixed()`
 *  would crash on strings. Returns null when the value isn't a finite number. */
function asNum(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Normalize the `reduces` field to a string[]. Accepts:
 *   - new format: ["ticket-volume", "response-time"]
 *   - legacy:     "ticket-volume|response-time" (Claude's pre-fix output)
 *   - single str: "ticket-volume" */
function normalizeReduces(v: string | string[] | undefined | null): string[] {
  if (!v) return [];
  if (Array.isArray(v)) return v.map(s => String(s).trim()).filter(Boolean);
  return String(v).split("|").map(s => s.trim()).filter(Boolean);
}

const REDUCTION_GOALS = ["ticket-volume", "response-time", "repeats", "escalations"] as const;
const GOAL_LABEL: Record<string, string> = {
  "ticket-volume": "Ticket volume",
  "response-time": "Response time",
  "repeats":       "Repeat complaints",
  "escalations":   "Escalations",
};

function pctPill(pct: number, goodHigh = true): string {
  const good = goodHigh ? pct >= 80 : pct <= 10;
  const mid  = goodHigh ? pct >= 60 : pct <= 25;
  if (good) return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25";
  if (mid)  return "bg-amber-500/10 text-amber-300 border border-amber-500/25";
  return "bg-red-500/10 text-red-300 border border-red-500/25";
}

// FAQ card component for 3x3 grid
function FAQCard({ item, index }: { item: { question: string; answer: string; frequency: number }; index: number }) {
  return (
    <div className="card p-3 flex flex-col h-full hover:bg-dark-bg3/40 transition-colors">
      <div className="flex items-start gap-2 mb-2">
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 shrink-0 whitespace-nowrap">
          #{index + 1}
        </span>
        <span className="text-[11px] text-dark-text3 shrink-0">{item.frequency} tickets</span>
      </div>
      <h4 className="text-sm font-medium text-dark-text mb-2 line-clamp-2">{item.question}</h4>
      <div className="text-[11px] text-dark-text2 leading-relaxed flex-1 line-clamp-4">
        {item.answer}
      </div>
    </div>
  );
}

export default function CustomerServicePage({ auth }: Props) {
  const [requestedTab, setTab] = useState<TabKey>("service");
  const canViewOverview = auth.canSubViewCustomerServiceOverview?.("customer_service") ?? false;

  const { dashboards } = useDashboardMenu();
  // Per-person keys set in Settings → Access Control → Configure.
  const csDashboard = dashboards.find(item => item.id === "customer_service");
  const csAccess = auth.sections?.customer_service;
  const role = auth.user?.role;
  const canUse = useCallback(
    (key: string) => canUseDashboardFeature(csDashboard, key, role, csAccess, dashboards),
    [csDashboard, role, csAccess, dashboards],
  );
  const tabs = useMemo(() => {
    const list: TabKey[] = ["service", "inbox"];
    if (canViewOverview) list.push("overview");
    // Missed Calls lives here now rather than in the sidebar, but it keeps its
    // own `missed_calls` permission — moving the view must not hand it to
    // everyone who can already see Customer Service.
    if (auth.canView("missed_calls")) list.push("missed_calls");
    // Chargeback Risk now opens as its own Orders tab.
    if (canUse("can_feature_cs_connection_sheet")) list.push("connection_sheet");
    if (canUse("can_feature_cs_connection")) list.push("connection");
    // Tabs switched off in Settings → Menu are hidden for everyone.
    return list.filter(key => key === "service" || isDashboardTabOn(dashboards, "customer_service", key));
  }, [auth, canViewOverview, dashboards, canUse]);
  const tab = tabs.includes(requestedTab) ? requestedTab : "service";
  const inPanel = useWorkspaceSubtabs(tabs.map(key => ({ key, label: TAB_LABELS[key] })), tab, key => setTab(key as never));

  useEffect(() => {
    if (!tabs.includes(requestedTab)) {
      setTab("service");
    }
  }, [tabs, requestedTab]);

  const [connectionSubTab, setConnectionSubTab] = useState<"summary" | "overview" | "missed_calls" | "chargeback_risk">("summary");
  const [connectionCsSummarySubTab, setConnectionCsSummarySubTab] = useState<"common" | "repeat" | "issues">("common");
  const [connectionCsOverviewSubTab, setConnectionCsOverviewSubTab] = useState<"kpis" | "log">("kpis");
  const [insightsFetchedAt, setInsightsFetchedAt] = useState<string | null>(null);
  const [overviewFetchedAt, setOverviewFetchedAt] = useState<string | null>(null);
  const [ticketLogFetchedAt, setTicketLogFetchedAt] = useState<string | null>(null);
  const [missedCallsFetchedAt, setMissedCallsFetchedAt] = useState<string | null>(null);
  const [chargebackFetchedAt, setChargebackFetchedAt] = useState<string | null>(null);
  /* Bumped by the page's Refresh button so the Missed Calls tab re-reads its
     sheet too — one Refresh at the top of the page means "refresh this page",
     whichever tab you are on. */
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [days, setDays] = useUserPreferenceState("customerService.days", 30);
  const [overview, setOverview] = useState<OverviewResp | null>(null);
  const [employees, setEmployees] = useState<EmployeesResp | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsResp | null>(null);
  const [faq, setFaq] = useState<{ question: string; answer: string; category: string; frequency: number }[] | null>(null);
  const [faqLoading, setFaqLoading] = useState(false);
  const [faqDays, setFaqDays] = useUserPreferenceState<30 | 60>("customerService.faqDays", 60);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  // New dashboard date range state (UI only for now)
  const [dashboardDateFrom, setDashboardDateFrom] = useUserPreferenceState("customerService.dateFrom", "");
  const [dashboardDateTo, setDashboardDateTo] = useUserPreferenceState("customerService.dateTo", "");

  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  // Inbound emails table
  const [inboundTickets, setInboundTickets] = useState<any[]>([]);
  const [inboundLoading, setInboundLoading] = useState(false);
  const [inboundFilterGroup, setInboundFilterGroup] = useUserPreferenceState("customerService.inbound.group", "");
  const [inboundFilterStatus, setInboundFilterStatus] = useUserPreferenceState("customerService.inbound.status", "");
  const [inboundFilterSupportEmail, setInboundFilterSupportEmail] = useUserPreferenceState("customerService.inbound.email", "");
  const [inboundGroups, setInboundGroups] = useState<string[]>([]);
  const [inboundSupportEmails, setInboundSupportEmails] = useState<string[]>([]);
  const [inboundPage, setInboundPage] = useState(0);
  const [inboundTotal, setInboundTotal] = useState(0);
  const ROWS = 30;
  const [drawerTicket, setDrawerTicket] = useState<any>(null);
  const [drawerConvs, setDrawerConvs] = useState<any[]>([]);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerReloading, setDrawerReloading] = useState(false);
  const [inboundSort, setInboundSort] = useUserPreferenceState<"opened_desc" | "opened_asc" | "closed_desc" | "closed_asc">("customerService.inbound.sort", "opened_desc");

  async function loadInbound() {
    setInboundLoading(true);
    try {
      const params: any = {
        source: 1,
        exclude_tags: "promotion,ad,marketing,newsletter",
        limit: ROWS,
        offset: inboundPage * ROWS,
        sort: inboundSort,
      };
      if (dashboardDateFrom) {
        params.date_from = dashboardDateFrom;
        if (dashboardDateTo) params.date_to = dashboardDateTo;
      } else {
        params.days = days || 30;
      }
      if (inboundFilterGroup) params.group_name = inboundFilterGroup;
      if (inboundFilterStatus) params.status = parseInt(inboundFilterStatus);
      if (inboundFilterSupportEmail) params.support_email = inboundFilterSupportEmail;
      const r = await api.csTickets(params);
      setInboundTickets(r.tickets || []);
      setInboundTotal(r.total);
    } catch { setInboundTickets([]); setInboundTotal(0); }
    finally { setInboundLoading(false); }
  }

  useEffect(() => { loadInbound(); }, [
    days, dashboardDateFrom, dashboardDateTo,
    inboundFilterGroup, inboundFilterStatus, inboundFilterSupportEmail, inboundPage, inboundSort
  ]);

  useEffect(() => {
    api.csGroupNames().then(setInboundGroups).catch(() => {});
    api.csSupportEmails().then(setInboundSupportEmails).catch(() => {});
  }, []);

  async function openDrawer(ticket: any) {
    setDrawerTicket(ticket);
    setDrawerLoading(true);
    setDrawerConvs([]);
    try {
      // Backend already filters automations/private notes.
      // All returned conversations are real customer<->agent messages.
      const r = await api.csTicketConversations(ticket.id);
      setDrawerConvs(r.conversations || []);
    } catch { setDrawerConvs([]); }
    finally { setDrawerLoading(false); }
  }

  async function reloadDrawerConversations() {
    if (!drawerTicket) return;
    setDrawerReloading(true);
    try {
      // force_refresh=true clears the backend cache and re-fetches from Freshdesk
      const r = await api.csTicketConversations(drawerTicket.id, true);
      setDrawerConvs(r.conversations || []);
    } catch { /* keep existing convs */ }
    finally { setDrawerReloading(false); }
  }
  useEffect(() => { loadAll(); /* eslint-disable-next-line */ }, [days, dashboardDateFrom, dashboardDateTo, canViewOverview]);
  useEffect(() => { if (overview) loadFAQ(); /* eslint-disable-next-line */ }, [faqDays]);

  async function loadAll() {
    if (!canViewOverview) {
      setOverview(null); setEmployees(null); setAnalytics(null);
      setOverviewFetchedAt(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError("");
    try {
      const params = dashboardDateFrom 
        ? { date_from: dashboardDateFrom, date_to: dashboardDateTo } 
        : { days: days || 30 };
      const [o, e, a] = await Promise.all([
        api.csOverview(params),
        api.csEmployees(params),
        api.csAnalytics(params),
      ]);
      setOverview(o); setEmployees(e); setAnalytics(a);
      setOverviewFetchedAt(new Date().toISOString());
      loadFAQ();
    } catch (err) {
      console.error("[CS] load failed", err);
      setLoadError(err instanceof Error ? err.message : "Customer Service data could not be loaded.");
      setOverviewFetchedAt(null);
    } finally {
      setLoading(false);
    }
  }

  async function runSync() {
    setSyncing(true);
    setSyncMsg(null);
    try {
      // Capture the previous sync log id so we can tell our new sync apart
      // from older completed ones when polling.
      const before = await api.csSyncStatus().catch(() => null);
      const prevId = before?.last_sync?.id ?? 0;

      await api.csSync();

      // Poll every 3s until our new sync entry shows completed/failed.
      const POLL = 3000;
      const TIMEOUT_MS = 5 * 60 * 1000;  // 5 min safety cap
      const startedAt = Date.now();
      while (true) {
        await new Promise(r => setTimeout(r, POLL));
        const s = await api.csSyncStatus().catch(() => null);
        const last = s?.last_sync;
        if (last && last.id > prevId) {
          if (last.status === "completed") {
            setSyncMsg(
              `Synced ${last.tickets_imported} tickets, ${last.agents_imported} agents`
            );
            await loadAll();
            break;
          }
          if (last.status === "failed") {
            setSyncMsg(`Sync failed: ${last.error}`);
            break;
          }
        }
        if (Date.now() - startedAt > TIMEOUT_MS) {
          setSyncMsg("Sync taking longer than expected — refresh manually.");
          break;
        }
      }
    } catch (e: any) {
      setSyncMsg(e?.message || "Sync failed");
    } finally {
      setSyncing(false);
    }
  }

  async function loadFAQ() {
    setFaqLoading(true);
    try {
      const r = await api.csFaq(faqDays);
      setFaq(r.faq || []);
    } catch (e: any) {
      console.error("[CS FAQ]", e);
      setFaq([]);
    } finally {
      setFaqLoading(false);
    }
  }

  async function syncTicketsForFAQ() {
    await runSync();
    await loadFAQ();
  }

  /* Freshdesk readiness, NOT a gate on the whole page.
     This used to be an early return, so the entire dashboard — tab bar included
     — was a spinner until three Freshdesk requests came back. That made Missed
     Calls, which reads an unrelated Google Sheet and needs none of this, appear
     not to open at all while Freshdesk was slow, and never open when it failed
     (`loadAll` leaves these null on error). Only the tabs that actually use the
     data wait for it now. */
  const csReady = Boolean(overview && employees && analytics);
  const k = overview?.kpis;

  /* The header's date controls, expressed as plain YYYY-MM-DD for the Missed
     Calls tab. A custom range is used as-is; a preset ("30d") is turned into the
     last N days ending today, which is what the preset already means for every
     other tab. Built from local date parts rather than `toISOString()`, which
     would shift the day for anyone behind UTC. */
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  let missedCallsFrom = dashboardDateFrom;
  let missedCallsTo = dashboardDateTo;
  if (!missedCallsFrom && days) {
    const end = new Date();
    const start = new Date();
    start.setDate(start.getDate() - (days - 1));
    missedCallsFrom = iso(start);
    missedCallsTo = iso(end);
  }

  const currentDateParams = () => dashboardDateFrom
    ? { date_from: dashboardDateFrom, date_to: dashboardDateTo }
    : { days: days || 30 };

  return (
    <div className={`mx-auto w-full max-w-[1600px] p-4 sm:p-5 xl:p-6 2xl:max-w-[1920px] transition-opacity duration-300 ${loading ? "pointer-events-none opacity-50" : "opacity-100"}`}>
      {/* Header */}
      <div className="mb-5 flex shrink-0 flex-wrap items-center justify-between gap-3">
        <SupportPageTitle><div>
          <PanelTitle className="text-xl font-bold flex items-center gap-2">
            <Headphones size={18} className="text-indigo-700 dark:text-indigo-300" />
            Customer Service
          </PanelTitle>
          <p className="text-xs text-dark-text3 mt-0.5">
            Freshdesk ticket performance, agent metrics, and AI pain-point detection
          </p>
        </div></SupportPageTitle>
        <SupportToolbar><FilterToolbar
          {...calendarDateFilters(dashboardDateFrom || daysAgoISO((days || 30) - 1), dashboardDateTo || todayISO(), (start, end) => {
            setDashboardDateFrom(start); setDashboardDateTo(end); if (start && end) setDays(0);
          })}
          actions={<><RefreshButton onRefresh={runSync} refreshing={syncing} label="Sync Freshdesk" busyLabel="Syncing…" />
            {syncMsg && <span className="max-w-[260px] truncate text-[10px] text-dark-text3" title={syncMsg}>{syncMsg}</span>}</>}
          refresh={{ onRefresh: () => {
              loadAll();
              // Drop the Missed Calls client cache before the refresh signal.
              // The page chunk is separate, so the clear has to finish first or
              // a mounted view can still serve the copy we meant to drop.
              void import("./MissedCallsPage").then(module => {
                module.clearMissedCallsCache();
                setRefreshSignal(n => n + 1);
              });
          } }}
        /></SupportToolbar>
      </div>

      {/* Tabs */}
      {/* Six tabs do not fit a phone. They scroll sideways in their own strip
          rather than pushing the page wider than the screen. */}
      {!inPanel && <div className="mb-5 flex gap-1 overflow-x-auto border-b border-dark-border [scrollbar-width:thin]">
        {tabs.map(t => (
          <button key={t} onClick={() => setTab(t)}
            className={`shrink-0 whitespace-nowrap px-4 py-2 text-xs font-medium rounded-t-lg transition-colors ${
              tab === t
                ? "bg-dark-bg2 text-dark-text border border-dark-border border-b-dark-bg2 -mb-px"
                : "text-dark-text3 hover:text-dark-text2"
            }`}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>}

      {/* ── Overview ── */}
      {tab === "overview" && <PageLoadingBoundary skeletonKey="customer_service:overview" tab="overview" contentOnly scope="page" name="Customer Service overview" variant="cards" loading={loading && !csReady} error={Boolean(loadError)}>
      {tab === "overview" && csReady && loadError && <div role="alert" className="card mb-4 flex items-center justify-between gap-3 text-xs text-dark-text2"><span>{loadError}</span><button type="button" disabled={loading} onClick={() => void loadAll()} className="btn-secondary shrink-0 text-xs">Retry</button></div>}
      {!csReady && loadError && <PageLoadError name="Customer Service overview" message={loadError} onRetry={() => void loadAll()} retrying={loading} />}

      {tab === "overview" && csReady && k && (
        <>
          <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            {[
              { label: "Total Tickets",       value: k.total_tickets,                  color: "text-indigo-700 dark:text-indigo-300", icon: MessageSquare, bg: "bg-indigo-500/10" },
              { label: "Solved",              value: k.solved_tickets,                 color: "text-emerald-700 dark:text-emerald-300", icon: CheckCircle2, bg: "bg-emerald-500/10" },
              { label: "Open",                value: k.open_tickets,                   color: "text-amber-700 dark:text-amber-300",  icon: AlertCircle,  bg: "bg-amber-500/10" },
              { label: "Avg First Response",  value: fmtSecs(k.avg_first_response_secs), color: "text-violet-700 dark:text-violet-300", icon: Clock,       bg: "bg-violet-500/10" },
              { label: "Avg Resolution",      value: fmtSecs(k.avg_resolution_secs),    color: "text-cyan-700 dark:text-cyan-300",   icon: Clock,        bg: "bg-cyan-500/10" },
              { label: "Active Agents",       value: k.active_agents,                  color: "text-blue-700 dark:text-blue-300",   icon: Users,        bg: "bg-blue-500/10" },
              { label: "Solved Today",        value: k.solved_today,                   color: "text-emerald-700 dark:text-emerald-300", icon: TrendingUp,  bg: "bg-emerald-500/10" },
            ].map((kpi, i) => (
              <div key={i} className="card">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[10px] text-dark-text3 font-medium">{kpi.label}</span>
                  <div className={`w-6 h-6 ${kpi.bg} rounded-md flex items-center justify-center`}>
                    <kpi.icon size={12} className={kpi.color} />
                  </div>
                </div>
                <div className={`text-xl font-bold ${kpi.color}`}>{kpi.value}</div>
              </div>
            ))}
          </div>

          <TicketLogTable 
            days={days}
            dateFrom={dashboardDateFrom}
            dateTo={dashboardDateTo}
            onLastUpdatedChange={(d) => setTicketLogFetchedAt(d ? d.toISOString() : null)}
          />
        </>
      )}

      </PageLoadingBoundary>}

      {tab === "service" && (
        <div className="space-y-4">
          <LazyPane label="cs insights dashboard"><CsInsightsDashboard
            canEdit={Boolean(auth.canEdit?.("customer_service")) && canUse("can_feature_cs_issues_edit")}
            dateParams={currentDateParams()} 
            onLastUpdatedChange={(d) => setInsightsFetchedAt(d ? d.toISOString() : null)}
          /></LazyPane>
        </div>
      )}
      {tab === "inbox" && (
        <LazyPane label="freshdesk inbox"><FreshdeskInbox canEdit={Boolean(auth.canEdit?.("customer_service"))} /></LazyPane>
      )}
      {/* ── Missed Calls ──
          The whole Missed Calls dashboard, rendered in `embedded` mode so it
          drops its own page frame and title. It reads its own sheet and keeps
          its own refresh, so the Freshdesk date range above does not apply to
          it — the coverage line inside states the week it is showing. */}
      {tab === "missed_calls" && (
        <LazyPane label="missed calls page"><MissedCallsPage
          embedded
          dateFrom={missedCallsFrom}
          dateTo={missedCallsTo}
          refreshSignal={refreshSignal}
          onLastUpdatedChange={d => setMissedCallsFetchedAt(d ? d.toISOString() : null)}
        /></LazyPane>
      )}



      {/* ── Connection Sheet ──
          Which upstream feed each column of each table comes from, and when it
          was last read. Two nested levels of tabs, so the inner level is pills
          against the outer file-tabs — same shape at both levels made it
          impossible to tell which one you were changing. */}
      {tab === "connection_sheet" && (() => {
        function formatDateTime(ts?: number | string | null): string {
          if (!ts) return "Loading...";
          try {
            const d = new Date(ts);
            if (isNaN(d.getTime())) return "Loading...";
            const day = String(d.getDate()).padStart(2, '0');
            const month = d.toLocaleString('default', { month: 'short' });
            const year = d.getFullYear();
            const time = d.toLocaleTimeString('default', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
            return `${month}-${day}-${year} ${time}`;
          } catch {
            return "Loading...";
          }
        }

        type Col = { header: string; source: string; note?: string; updatedAt: string };

        /* Every column in a table shares one source and one timestamp, so they
           are stated once rather than repeated on each entry. */
        const cols = (source: string, updatedAt: string, headers: string[]): Col[] =>
          headers.map(header => ({ header, source, updatedAt }));

        function CsMatrix({ cols }: { cols: Col[] }) {
          return (
            <div className="overflow-x-auto">
              <ColorableTable id="CustomerServicePage-1"><table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b-2 border-dark-border bg-dark-bg2 text-[10px] font-semibold uppercase tracking-[0.09em] text-dark-text3">
                    <th className="sticky left-0 z-10 min-w-[120px] bg-dark-bg2 px-2 py-2.5">Name</th>
                    {cols.map(c => (
                      <th key={c.header} className="min-w-[130px] whitespace-nowrap px-2 py-2.5">{c.header}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-dark-border/50 text-dark-text">
                  <tr className="transition-colors hover:bg-dark-bg3/50 h-10">
                    <td className="sticky left-0 bg-dark-bg2 px-2 py-2 font-semibold text-dark-text">Connection</td>
                    {cols.map(c => (
                      <td key={c.header} className="px-2 py-2">
                        <div className="text-dark-text2">{c.source}</div>
                        {c.note && <div className="mt-0.5 text-[10px] text-dark-text3">{c.note}</div>}
                      </td>
                    ))}
                  </tr>
                  <tr className="transition-colors hover:bg-dark-bg3/50 h-10">
                    <td className="sticky left-0 bg-dark-bg2 px-2 py-2 font-semibold text-dark-text">Updated At</td>
                    {cols.map(c => (
                      <td key={c.header} className="px-2 py-2 tabular-nums text-dark-text2">{c.updatedAt || "—"}</td>
                    ))}
                  </tr>
                </tbody>
              </table></ColorableTable>
            </div>
          );
        }

        const FRESHDESK_LOG = "Google Sheets (Freshdesk Log)";
        const OOMA_SHEET = "Google Sheets (Ooma Calls Review)";
        const CHARGEBACK_SHEET = "Google Sheets (Chargeback Risk Auditor)";
        const insightsAt = formatDateTime(insightsFetchedAt);
        const overviewAt = formatDateTime(overviewFetchedAt);
        const logAt      = formatDateTime(ticketLogFetchedAt);
        const callsAt    = formatDateTime(missedCallsFetchedAt);
        const chargebackAt = formatDateTime(chargebackFetchedAt);

        const MATRICES = {
          common: cols(FRESHDESK_LOG, insightsAt, ["Total Tickets", "Category KPI Counts"]),
          repeat: cols(FRESHDESK_LOG, insightsAt, ["Rank", "Category", "Question", "Answer", "Count"]),
          issues: cols(FRESHDESK_LOG, insightsAt, ["Run Timestamp", "Date", "Tag", "Item", "Cause", "Suggested Fix", "Ticket Link", "Status"]),
          kpis:   cols("Freshdesk REST API", overviewAt, ["Total Tickets", "Solved", "Open", "Avg First Response", "Avg Resolution", "Active Agents", "Solved Today"]),
          log:    cols("Google Sheets (Ticket Log Sheet)", logAt, ["Ticket ID", "Status", "Customer Email", "Subject", "Priority", "Source", "Created At", "Resolved At"]),
        };

        /* Missed Calls reads its own sheet, so its columns are listed separately.
           Answered and Missed % are worked out by the dashboard rather than read
           from the sheet, and the note says so — otherwise someone goes looking
           for those columns in the workbook and cannot find them. */
        const missedCallsCols: Col[] = [
          ...cols(OOMA_SHEET, callsAt, ["Date", "Inbound", "Outbound", "Missed", "Returned missed"]),
          { header: "Answered", source: "Calculated", note: "Inbound − Missed", updatedAt: callsAt },
          { header: "Missed %", source: "Calculated", note: "Missed ÷ Inbound", updatedAt: callsAt },
        ];

        /* Chargeback Risk reads its own sheet too. "Handled by" is the one
           column the dashboard owns rather than reads: the sheet has no such
           field, so assignments are stored here and merged on read. Saying so
           stops anyone looking for it in the workbook. */
        const chargebackCols: Col[] = [
          ...cols(CHARGEBACK_SHEET, chargebackAt,
            ["Date", "Order #", "Order", "Ticket", "Issue", "Priority", "Next step"]),
          { header: "Handled by", source: "Dashboard", note: "Assigned here, not on the sheet", updatedAt: chargebackAt },
        ];

        const SUB_TABS = ([
          { key: "summary", label: "Summary" },
          { key: "overview", label: "Overview" },
          { key: "missed_calls", label: "Missed Calls" },
          { key: "chargeback_risk", label: "Chargeback Risk" },
        ] as const).filter(item =>
          (item.key !== "overview" || canViewOverview) &&
          (item.key !== "missed_calls" || auth.canView("missed_calls")) &&
          (item.key !== "chargeback_risk" || auth.canView("chargeback_risk")));

        const SUMMARY_SUB_TABS = [
          { key: "common", label: "Common Issues" },
          { key: "repeat", label: "Repeat Questions" },
          { key: "issues", label: "Issues & Anomalies" },
        ] as const;

        const OVERVIEW_SUB_TABS = [
          { key: "kpis", label: "KPI Overview" },
          { key: "log", label: "Ticket Log" },
        ] as const;

        const pill = (on: boolean) =>
          `rounded-lg border px-3.5 py-1.5 text-[11px] font-bold transition-colors ${
            on
              ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
              : "border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text2"
          }`;

        const subPill = (on: boolean) =>
          `rounded-lg border px-3 py-1 text-[10px] font-bold transition-colors ${
            on
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              : "border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text2"
          }`;

        return (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {SUB_TABS.map(t => (
                <button key={t.key} type="button" onClick={() => setConnectionSubTab(t.key)}
                  aria-current={connectionSubTab === t.key ? "page" : undefined}
                  className={pill(connectionSubTab === t.key)}>
                  {t.label}
                </button>
              ))}
            </div>

            {connectionSubTab === "summary" && (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {SUMMARY_SUB_TABS.map(t => (
                    <button key={t.key} type="button" onClick={() => setConnectionCsSummarySubTab(t.key)}
                      aria-current={connectionCsSummarySubTab === t.key ? "page" : undefined}
                      className={subPill(connectionCsSummarySubTab === t.key)}>
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                  <CsMatrix cols={MATRICES[connectionCsSummarySubTab]} />
                </div>
              </div>
            )}

            {connectionSubTab === "overview" && canViewOverview && (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {OVERVIEW_SUB_TABS.map(t => (
                    <button key={t.key} type="button" onClick={() => setConnectionCsOverviewSubTab(t.key)}
                      aria-current={connectionCsOverviewSubTab === t.key ? "page" : undefined}
                      className={subPill(connectionCsOverviewSubTab === t.key)}>
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                  <CsMatrix cols={MATRICES[connectionCsOverviewSubTab]} />
                </div>
              </div>
            )}

            {/* Missed Calls has no nested level — it is one sheet, one table. */}
            {connectionSubTab === "missed_calls" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix cols={missedCallsCols} />
                <p className="mt-4 text-[11px] leading-relaxed text-dark-text3">
                  "Updated At" is when this browser last read the sheet, so it fills in once you
                  have opened the <span className="text-dark-text2">Missed Calls</span> tab. The sheet
                  itself is replaced by hand each week.
                </p>
              </div>
            )}

            {/* Same shape as Missed Calls — one sheet, one table, no nesting. */}
            {connectionSubTab === "chargeback_risk" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix cols={chargebackCols} />
                <p className="mt-4 text-[11px] leading-relaxed text-dark-text3">
                  Open <span className="text-dark-text2">Orders ? Chargeback Risk</span> to review the latest cases.
                  The workbook is produced by the audit run, and the server re-reads it on its own schedule.
                </p>
              </div>
            )}
          </div>
        );
      })()}

      {/* ── Connection ──
          One card per upstream system, driven by CONNECTIONS below. These were
          four hand-copied blocks; a single card component means a change to the
          layout cannot land on three of them and miss the fourth. */}
      {tab === "connection" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {CONNECTIONS.map(c => <ConnectionCard key={c.name} {...c} />)}
        </div>
      )}

    </div>
  );
}

// ── Connection cards ──────────────────────────────────────────
/* The upstream systems this dashboard reads. Static reference material — it
 * describes how the page is wired, not live status, so it is declared here
 * rather than fetched. */

const CONN_TONES = {
  indigo:  "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  violet:  "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  emerald: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
} as const;

type Connection = {
  name: string;
  subtitle: string;
  icon: React.ElementType;
  tone: keyof typeof CONN_TONES;
  description: string;
  usedIn: string[];
  rows: [string, string][];
  link?: { href: string; label: string };
};

const CONNECTIONS: Connection[] = [
  {
    name: "Freshdesk REST API",
    subtitle: "Helpdesk ticket sync",
    icon: Headphones,
    tone: "indigo",
    description:
      "Reads incoming and resolved tickets, agent lists, resolution times and customer survey ratings straight from the Freshdesk endpoint.",
    usedIn: ["Customer Service", "AI CSAT", "Freshdesk scheduler", "Chatbot support"],
    rows: [
      ["Domain", "thedressoutlet.freshdesk.com"],
      ["Default sync", "Every 3600 seconds"],
    ],
  },
  {
    name: "Shopify Admin API",
    subtitle: "Multi-store commerce",
    icon: ShoppingBag,
    tone: "violet",
    description:
      "Fetches orders, variants, product data, revenue attribution and store-level inventory used by the chatbot and customer service workflows.",
    usedIn: ["Products", "Revenue attribution", "Chatbot", "Store connections"],
    rows: [
      ["API version", "2024-04"],
      ["Stores", "TDO, WDO, KOS, IM"],
    ],
  },
  {
    name: "Google Analytics 4",
    subtitle: "Analytics Data API",
    icon: BarChart2,
    tone: "emerald",
    description:
      "Provides traffic, sessions, engagement and revenue figures used by the chatbot analytics and customer intelligence features.",
    usedIn: ["Content metrics", "Analytics", "Chatbot analytics"],
    rows: [
      ["Default property", "348087917"],
      ["Metric windows", "7 / 14 / 30 / 60 / 90 days"],
    ],
  },
  {
    name: "Google Sheets API",
    subtitle: "Ticket Log integration",
    icon: Table2,
    tone: "emerald",
    description:
      "Reads the Google Sheet used to track and audit customer service tickets, pulling that data live into the dashboard.",
    usedIn: ["Ticket Log", "Overview"],
    rows: [["Sheet ID", "1ed4hPSt…5d5E"]],
    link: {
      href: "https://docs.google.com/spreadsheets/d/1ed4hPSt2KKPD4Y4-hnyZVk7OySDODewPuzriSsF5d5E/edit?gid=1280757628#gid=1280757628",
      label: "Open sheet",
    },
  },
  {
    name: "Chargeback Risk Auditor",
    subtitle: "Chargeback Risk Auditor sheet",
    icon: ShieldAlert,
    tone: "violet",
    description:
      "The audit sheet behind the Chargeback Risk tab — one row per customer who looks likely to dispute a charge, with the problem, how urgent it is and what to do next. Read straight from the sheet; the actions taken on a case go to Shopify and Freshdesk, never back to the workbook.",
    usedIn: ["Chargeback Risk"],
    rows: [
      ["Sheet ID", "1VovO8yO…nn18"],
      ["Updated", "Daily / Automated"],
    ],
    link: {
      href: "https://docs.google.com/spreadsheets/d/1VovO8yO5k81CUmqiqY97w7anrST_SnZnLIJCCbznn18/edit?gid=1243810343#gid=1243810343",
      label: "Open sheet",
    },
  },
  {
    name: "Ooma Calls Review",
    subtitle: "Missed Calls sheet",
    icon: PhoneMissed,
    tone: "indigo",
    description:
      "The weekly call export behind the Missed Calls tab — inbound, outbound, missed and returned calls, one row per day. Read straight from the sheet; nothing is stored here.",
    usedIn: ["Missed Calls"],
    rows: [
      ["Sheet ID", "1Ned4TZT…XBFGA"],
      ["Updated", "Weekly, by hand"],
    ],
    link: {
      href: "https://docs.google.com/spreadsheets/d/1Ned4TZTlVcJiwUIUS5zfwx2jeWkRiYqsorgNuYXBFGA/edit?gid=0#gid=0",
      label: "Open sheet",
    },
  },
];

function ConnectionCard({ name, subtitle, icon: Icon, tone, description, usedIn, rows, link }: Connection) {
  return (
    <div className="card flex flex-col border-dark-border transition-colors hover:border-indigo-500/30">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${CONN_TONES[tone]}`}>
            <Icon size={14} />
          </span>
          <div className="min-w-0">
            <h4 className="truncate text-[13px] font-bold leading-tight text-dark-text">{name}</h4>
            <p className="mt-0.5 truncate text-[10px] text-dark-text3">{subtitle}</p>
          </div>
        </div>
        {/* Static, not a pulsing dot: these cards describe how the page is wired,
            and an animated badge reads as a live health check it is not. */}
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 size={11} /> Connected
        </span>
      </div>

      <p className="mb-4 text-[11px] leading-relaxed text-dark-text3">{description}</p>

      <div className="mb-4">
        <div className="mb-2 text-[9px] font-bold uppercase tracking-[0.09em] text-dark-text3">Used in</div>
        <div className="flex flex-wrap gap-1.5">
          {usedIn.map(item => (
            <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">
              {item}
            </span>
          ))}
        </div>
      </div>

      <dl className="mt-auto space-y-2 border-t border-dark-border pt-3">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3 text-[11px]">
            <dt className="shrink-0 text-dark-text3">{label}</dt>
            <dd className="min-w-0 truncate text-right font-semibold text-dark-text2" title={value}>{value}</dd>
          </div>
        ))}
        {link && (
          <a
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-700 dark:hover:text-indigo-300"
          >
            <ExternalLink size={12} /> {link.label}
          </a>
        )}
      </dl>
    </div>
  );
}

// ── tiny inline atoms ─────────────────────────────────────────

function Stat({ label, value, color = "text-dark-text" }: { label: string; value: any; color?: string }) {
  return (
    <div className="bg-dark-bg3 rounded-md px-2 py-1.5 text-center">
      <div className={`text-sm font-bold ${color}`}>{value}</div>
      <div className="text-[9px] text-dark-text3">{label}</div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: any }) {
  return (
    <div className="flex justify-between text-[11px]">
      <span className="text-dark-text3">{label}</span>
      <span className="text-dark-text2 font-medium">{value}</span>
    </div>
  );
}
