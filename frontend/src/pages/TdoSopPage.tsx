import { PanelTitle } from "../components/products/PanelTitle";
import { ProductTableView as ColorableTable } from "../components/table/ProductTableView";
import { FilterDropdown, TemplateDateControls } from "../components/custom-pages/Filters";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { SopCellPreview } from "../components/sop/SopCellPreview";
import { useTeamSearch, useTeamWeek, useTeamWeekControls } from "../components/teamAutomationFilters";
import { OrdersToolbar as ListingToolbar, OrdersPageTitle as ListingPageTitle } from "../components/orders/OrdersToolbar";
import { TableLoadingBoundary } from "../components/ui/TableLoadingBoundary";
import { SkTable, SkBlock } from "../components/ui/SkeletonPrimitives";
import PageSkeleton from "../components/ui/PageSkeleton";
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { api, type TdoEmployeeRankingReview, type SopTask } from '../lib/api';
import { trackerRowToSopTask } from '../components/sop/trackerTasks';
import { Award, ChevronLeft, ChevronRight, ClipboardList, RefreshCcw, ExternalLink, Shield, FileText, Zap, Hand, Minus, TrendingUp, Users } from 'lucide-react';
import { PageLoadError } from '../components/ui/PageLoader';
import { PageLoadingBoundary } from '../components/ui/PageLoadingBoundary';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { User } from '../types';
import CustomerServiceDashboard from '../components/sop/CustomerServiceDashboard';
import SopComplianceStatus from '../components/sop/SopComplianceStatus';
import { AiTeamDashboard } from '../components/sop/AiTeamDashboard';
import { HourlyDashboard } from '../components/sop/HourlyDashboard';
import { DepartmentTaskRows, filterDepartmentTasks, taskFrequency, TRACKER_TASK_COLUMNS, useDepartmentTasks } from '../components/sop/DepartmentTaskRows';

interface TdoSopPageProps {
  auth: {
    user: User | null;
    canEdit?: (section: string) => boolean;
  };
  selectedDepartment?: string;
  embedded?: boolean;
  initialSubTab?: SubTab;
  onOpenSopTask?: (task: SopTask) => void;
  hideDayChecklistColumns?: boolean;
  externalOwner?: string;
  externalDoer?: string;
  externalFreq?: string;
  externalSearch?: string;
  onFiltersReady?: (f: Filters) => void;
  refreshKey?: number;
  canOpenDetails?: boolean;
  canEditTracker?: boolean;
  canDeleteTasks?: boolean;
  canViewHourlyLog?: boolean;
  canRefresh?: boolean;
}

interface RowData {
  sheet_row: number;
  values: string[];
}

interface Filters {
  owners: string[];
  doers: string[];
  departments: string[];
  frequencies: string[];
}

// Fixed pixel widths per column. These feed a <colgroup> so the table has a
// deterministic layout (no more crushed/overlapping columns). The sum is the
// table's intrinsic width; the parent scrolls horizontally when narrower.
const W_TASK = 300;
const W_FINAL_APPROVAL = 170;
const W_DOERS = 150;
const W_ACCESS = 210;
const W_VIDEOS = 90;
const W_FREQ = 130;
const W_NOTES = 280;
const W_PRIORITY = 120;
const W_STATUS = 140;
const W_DAY = 118;
const W_TOTAL = 96;
const STANDARD_DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ALL_PAGE_SIZE = 25;

// Frequency choices offered by the inline Frequency-column dropdown.
const FREQUENCY_OPTIONS = ['Daily', 'Weekly', 'As Needed'];
const PRIORITY_OPTIONS = ['High', 'Medium', 'Low', 'Urgent'];

function getPriorityColor(pri: string) {
  const p = (pri || '').toLowerCase();
  if (p === 'urgent') return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
  if (p === 'high') return 'bg-orange-500/15 text-orange-300 border-orange-500/30';
  if (p === 'medium') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  if (p === 'low') return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  return 'bg-dark-bg3 text-dark-text2 border-dark-border';
}

// Fallback column indices (0-based) matching the sheet's header row.
const FALLBACK_COL_DEPT = 5;

// Shared gridline classes so every cell separates cleanly, like a spreadsheet.
const CELL_BORDER = 'border-r border-dark-border/60';

// Local date helpers (same convention as CustomerServiceDashboard)
function formatTrackerSyncedAt(value: string | null | undefined): string {
  if (!value) return '';
  const parsed = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function isoLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function mondayOf(d: Date): Date {
  const x = new Date(d);
  const wd = (x.getDay() + 6) % 7; // 0 = Monday
  x.setDate(x.getDate() - wd);
  x.setHours(0, 0, 0, 0);
  return x;
}
function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return isoLocal(d);
}

type SubTab = 'tracker' | 'hourly' | 'employeeRanking' | 'connections';

const EMPLOYEE_RANKINGS = [
  { name: 'Abhishek', role: 'SOP Execution', score: 94, completed: 47, hours: 38, accuracy: 97, color: '#818cf8', trend: [6, 7, 8, 7, 9, 5, 5] },
  { name: 'Keshav', role: 'Workflow QA', score: 89, completed: 42, hours: 36, accuracy: 94, color: '#22d3ee', trend: [5, 6, 7, 6, 8, 5, 5] },
  { name: 'Shailesh', role: 'Task Support', score: 84, completed: 39, hours: 34, accuracy: 91, color: '#34d399', trend: [4, 6, 6, 7, 7, 5, 4] },
];

const EMPLOYEE_RANKING_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const EMPLOYEE_RANKING_REVIEWERS = ['Prerna', 'Yash'];

function rankingReviewKey(employeeName: string, reviewer: string): string {
  return `${employeeName}::${reviewer}`;
}

function emptyRankingReview(reviewDate: string, employeeName: string, reviewer: string): TdoEmployeeRankingReview {
  return {
    review_date: reviewDate,
    employee_name: employeeName,
    reviewer,
    redo_tasks: 0,
    refused_tasks: 0,
    repeated_reminders: 0,
    notes: '',
    updated_at: '',
  };
}

const EMPLOYEE_RANKING_CHART = EMPLOYEE_RANKING_DAYS.map((day, index) => ({
  day,
  Abhishek: EMPLOYEE_RANKINGS[0].trend[index],
  Keshav: EMPLOYEE_RANKINGS[1].trend[index],
  Shailesh: EMPLOYEE_RANKINGS[2].trend[index],
}));

/** Inline Frequency pill with a dropdown — click to pick a value, saves to the sheet.
 *  Styled to match the Priority dropdown (same pill, panel, and option look). */
function FreqDropdown({
  value, options, getColor, busy, onSave,
}: {
  value: string;
  options: string[];
  getColor: (freq: string) => string;
  busy: boolean;
  onSave: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const display = value || 'Unknown';
  const allOptions = options.includes(display) ? options : [display, ...options];

  return (
    <div ref={ref} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        disabled={busy}
        className="group inline-flex items-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3 disabled:opacity-40"
        title={busy ? 'Saving...' : 'Click to change frequency'}
      >
        <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none whitespace-nowrap ${getColor(display)}`}>
          {display}
        </span>
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-56 min-w-[150px] overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-xl shadow-black/40">
          {allOptions.map(opt => (
            <button
              key={opt}
              type="button"
              onClick={() => { setOpen(false); if (opt !== display) onSave(opt); }}
              className="flex w-full items-center justify-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3"
            >
              <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none whitespace-nowrap ${getColor(opt)}`}>{opt}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Inline Priority pill with a dropdown — click to pick High, Medium, Low, Urgent. */
function PriorityDropdown({
  value, options = PRIORITY_OPTIONS, getColor = getPriorityColor, busy, onSave,
}: {
  value: string;
  options?: string[];
  getColor?: (pri: string) => string;
  busy?: boolean;
  onSave: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const display = value || 'Medium';
  const allOptions = options.includes(display) ? options : [display, ...options];

  return (
    <div ref={ref} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        disabled={busy}
        className="group inline-flex items-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3 disabled:opacity-40"
        title={busy ? 'Saving...' : 'Click to change priority'}
      >
        <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide leading-none whitespace-nowrap ${getColor(display)}`}>
          {display}
        </span>
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-56 min-w-[130px] overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-xl shadow-black/40">
          {allOptions.map(opt => (
            <button
              key={opt}
              type="button"
              onClick={() => { setOpen(false); if (opt !== display) onSave(opt); }}
              className="flex w-full items-center justify-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3"
            >
              <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide leading-none whitespace-nowrap ${getColor(opt)}`}>{opt}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function TdoSopPage({ auth, selectedDepartment, embedded = false, initialSubTab = 'hourly', onOpenSopTask, hideDayChecklistColumns = false, externalOwner, externalDoer, externalFreq, externalSearch: parentSearch, onFiltersReady, refreshKey = 0,
  canOpenDetails = true, canEditTracker = true, canDeleteTasks = true, canViewHourlyLog = true, canRefresh = true,
}: TdoSopPageProps) {
  const { search: teamSearch, grouped } = useTeamSearch();
  const externalSearch = parentSearch ?? (grouped ? teamSearch : undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sheetWarning, setSheetWarning] = useState<string | null>(null);

  // View state
  const [subTab, setSubTab] = useState<SubTab>(initialSubTab);
  useTeamWeekControls(subTab === 'tracker');

  // Data
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<RowData[]>([]);
  const [availableFilters, setAvailableFilters] = useState<Filters>({
    owners: [], doers: [], departments: [], frequencies: []
  });
  const [csMetrics, setCsMetrics] = useState<any[]>([]);

  // State
  const [spreadsheetId, setSpreadsheetId] = useState('');
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [updatingCells, setUpdatingCells] = useState<Set<string>>(new Set());
  const [taskPriorities, setTaskPriorities] = useState<Record<string, string>>({});

  useEffect(() => {
    api.getTdoSopPriorities()
      .then(res => setTaskPriorities(res.priorities || {}))
      .catch(() => { /* optional */ });
  }, []);

  // Active Filters
  const [activeOwner, setActiveOwner] = useState('');
  const [activeDoer, setActiveDoer] = useState('');
  const [activeDept, setActiveDept] = useState(selectedDepartment || '');
  const [activeFreq, setActiveFreq] = useState('');
  const [page, setPage] = useState(1);
  const [rowTotal, setRowTotal] = useState(0);
  const [sheetQuery, setSheetQuery] = useState('');
  useEffect(() => {
    if (selectedDepartment !== undefined && selectedDepartment !== activeDept) {
      setActiveDept(selectedDepartment);
    }
  }, [selectedDepartment, activeDept]);

  // External filters (shared bar rendered by the parent SopPage) drive the same
  // backend-filtered state; the internal admin bar is hidden while controlled.
  useEffect(() => {
    if (externalOwner !== undefined && externalOwner !== activeOwner) setActiveOwner(externalOwner);
  }, [externalOwner, activeOwner]);

  useEffect(() => {
    if (externalDoer !== undefined && externalDoer !== activeDoer) setActiveDoer(externalDoer);
  }, [externalDoer, activeDoer]);

  useEffect(() => {
    if (externalFreq !== undefined && externalFreq !== activeFreq) setActiveFreq(externalFreq);
  }, [externalFreq, activeFreq]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSheetQuery((externalSearch || '').trim()), 250);
    return () => window.clearTimeout(timer);
  }, [externalSearch]);

  // Week selector for the All Departments view (mirrors the CS dashboard toggle)
  const todayMonday = useMemo(() => isoLocal(mondayOf(new Date())), []);
  const thisFriday = addDays(todayMonday, 4);
  const [weekStart, setWeekStart] = useTeamWeek();
  const [csWeekDays, setCsWeekDays] = useState<{ date: string; weekday: string; short: string }[]>([]);
  const [rankingReviewDate, setRankingReviewDate] = useState(thisFriday);
  const [rankingReviews, setRankingReviews] = useState<Record<string, TdoEmployeeRankingReview>>({});
  const [rankingReviewsLoading, setRankingReviewsLoading] = useState(false);
  const [rankingReviewSaving, setRankingReviewSaving] = useState<string | null>(null);
  const [rankingReviewError, setRankingReviewError] = useState<string | null>(null);

  // ── Child dashboard states (so the global header can show them) ──
  const [childLoading, setChildLoading] = useState(false);
  const [childLastUpdated, setChildLastUpdated] = useState<Date | null>(null);
  const [globalRefreshTrigger, setGlobalRefreshTrigger] = useState(0);
  const created = useDepartmentTasks(selectedDepartment ?? activeDept, subTab === 'tracker', refreshKey + globalRefreshTrigger);
  const createdTasks = useMemo(() => filterDepartmentTasks(created.tasks, { owner: activeOwner, doer: activeDoer, frequency: activeFreq, search: externalSearch }), [created.tasks, activeOwner, activeDoer, activeFreq, externalSearch]);
  const fetchVersion = useRef(0);
  const appliedRefreshKey = useRef(refreshKey);

  // Filter options supplied by the AI Team sheet (used when that dept is active)
  const [aiFilters, setAiFilters] = useState<{ owners: string[]; frequencies: string[] }>({
    owners: [], frequencies: []
  });

  const isAdmin = auth.user?.role === 'admin';
  const canViewEmployeeRanking = isAdmin;
  const mainTabs: SubTab[] = canViewEmployeeRanking
    ? ['hourly', 'employeeRanking', 'connections']
    : ['hourly', 'connections'];
  const inPanel = useWorkspaceSubtabs(mainTabs.map(key => ({ key, label: key === "tracker" ? "Responsibility Tracker" : key === "hourly" ? "Hourly" : key === "employeeRanking" ? "Employee Ranking" : "Connections" })), subTab, key => setSubTab(key as SubTab), !embedded);
  const isAiTeam = activeDept === 'AI Team';
  const isCustomerService = activeDept === 'Customer Service';
  // Admins and any user granted tdo_sop edit access can tick/untick the day
  // checkboxes; everyone else sees them read-only.
  const canEditSheet = canEditTracker && (typeof auth.canEdit === 'function' ? auth.canEdit('tdo_sop') : isAdmin);
  const editAccessRef = useRef(canEditSheet);
  editAccessRef.current = canEditSheet;
  const mountedRef = useRef(true);
  const editSource = selectedDepartment ?? activeDept;
  const editSourceRef = useRef(editSource);
  editSourceRef.current = editSource;
  const canEditNow = () => mountedRef.current && editAccessRef.current && editSourceRef.current === editSource;
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const refreshAccessRef = useRef(canRefresh);
  refreshAccessRef.current = canRefresh;

  // Report the filter options fetched from the backend up to the shared bar.
  useEffect(() => {
    if (onFiltersReady && !isAiTeam) {
      const names = created.tasks.flatMap(task => task.assignees.map(person => person.name));
      onFiltersReady({ ...availableFilters,
        owners: [...new Set([...availableFilters.owners, ...names])].sort(),
        doers: [...new Set([...availableFilters.doers, ...names])].sort(),
        frequencies: [...new Set([...availableFilters.frequencies, ...created.tasks.map(taskFrequency)])].sort(),
      });
    }
  }, [availableFilters, onFiltersReady, isAiTeam, created.tasks]);

  // The AI Team view is a separate sheet — report its own options (owners +
  // frequencies; there are no doers on that tab) so the bar matches the section.
  useEffect(() => {
    if (onFiltersReady && isAiTeam) {
      onFiltersReady({ owners: [...new Set([...aiFilters.owners, ...created.tasks.flatMap(task => task.assignees.map(person => person.name))])].sort(), doers: [], departments: [], frequencies: [...new Set([...aiFilters.frequencies, ...created.tasks.map(taskFrequency)])].sort() });
    }
  }, [isAiTeam, aiFilters, onFiltersReady, created.tasks]);

  const fetchData = async (refresh = false) => {
    const version = ++fetchVersion.current;
    // The AI Team view is a dedicated sheet with its own component/fetch —
    // skip the main Tracker fetch entirely while it is selected.
    if (activeDept === 'AI Team') return;
    setError(null);
    const params: { owner?: string; doer?: string; department?: string; frequency?: string; week_start?: string; refresh?: boolean; page?: number; page_size?: number; q?: string } = {};
    if (activeOwner) params.owner = activeOwner;
    if (activeDoer) params.doer = activeDoer;
    if (activeDept) params.department = activeDept;
    if (activeFreq) params.frequency = activeFreq;
    // Week toggle only applies to the All Departments view (CS auto rows).
    // That view also asks for one page, so the response is the visible rows.
    if (!activeDept) {
      params.week_start = weekStart;
      params.page = page;
      params.page_size = ALL_PAGE_SIZE;
      if (sheetQuery) params.q = sheetQuery;
    }
    const cacheKey = `tdo.sop.sheet.${JSON.stringify(params)}`;
    const readSnap = () => {
      try { return JSON.parse(sessionStorage.getItem(cacheKey) || localStorage.getItem(cacheKey) || "null"); }
      catch { return null; }
    };
    const writeSnap = (payload: unknown) => {
      const text = JSON.stringify(payload);
      try { sessionStorage.setItem(cacheKey, text); } catch { /* quota */ }
      try { localStorage.setItem(cacheKey, text); } catch { /* quota */ }
    };
    const paint = (res: Awaited<ReturnType<typeof api.getTdoSopSheet>>) => {
      setSpreadsheetId(res.spreadsheet_id);
      setHeaders(res.headers);
      setRows(res.rows);
      setRowTotal(typeof res.total === 'number' ? res.total : res.rows.length);
      setAvailableFilters(res.filters);
      // Older cached payloads still carry these. A fresh sheet read leaves them
      // empty on purpose, and must not wipe numbers loaded from the week API.
      if (res.cs_metrics?.length) setCsMetrics(res.cs_metrics);
      if (res.cs_week_days?.length) setCsWeekDays(res.cs_week_days);
      setSyncedAt(res.synced_at || null);
      setSheetWarning(res.warning || null);
      setLastUpdated(new Date());
      setLoading(false);
    };
    let painted = false;
    if (!refresh) {
      try {
        const cached = readSnap();
        const fitsPage = !params.page_size || (Array.isArray(cached?.rows) && cached.rows.length <= params.page_size);
        if (cached && Array.isArray(cached.rows) && fitsPage && version === fetchVersion.current) {
          paint(cached);
          painted = true;
        }
      } catch { /* a bad cache just means we wait for the network */ }
    }
    if (!painted) setLoading(true);
    if (refresh && refreshAccessRef.current) params.refresh = true;
    try {
      const res = await api.getTdoSopSheet(params);
      if (version !== fetchVersion.current) return;
      paint(res);
      writeSnap({ ...res, refresh: undefined });
    } catch (err: any) {
      if (version === fetchVersion.current) setError(err.message || 'Failed to load SOP data');
    } finally {
      if (version === fetchVersion.current) setLoading(false);
    }
  };

  useEffect(() => {
    const syncFromSheet = refreshKey !== appliedRefreshKey.current;
    appliedRefreshKey.current = refreshKey;
    if (subTab !== 'tracker') return;
    // Keep the current table visible during Refresh; filters/pages still clear
    // their previous rows so another section's data is never presented as new.
    if (!syncFromSheet) setRows([]);
    fetchData(syncFromSheet);
    return () => { fetchVersion.current++; };
  }, [subTab, activeOwner, activeDoer, activeDept, activeFreq, weekStart, refreshKey, activeDept ? 0 : page, activeDept ? '' : sheetQuery]);

  const showTrackerTable = !activeDept && !isAiTeam && !isCustomerService;
  useEffect(() => {
    // The week grid is a separate read from the tracker rows. Start it with the
    // sheet instead of after the sheet returns, so a cold Google read is not
    // paid twice in a row.
    if (subTab !== 'tracker' || !showTrackerTable) return;
    let cancelled = false;
    const loadMetrics = (force: boolean) => {
      api.getCsDashboardWeek(activeDept ? undefined : weekStart, undefined, force)
        .then(res => {
          if (cancelled) return;
          setCsMetrics(res.metrics || []);
          setCsWeekDays(res.days || []);
        })
        .catch(() => { /* the tracker still renders from the sheet */ });
    };
    loadMetrics(refreshKey > 0);
    const refresh = () => { if (document.visibilityState === 'visible') loadMetrics(false); };
    window.addEventListener('sop_returns_updated', refresh);
    const interval = window.setInterval(refresh, 180000);
    return () => {
      cancelled = true;
      window.removeEventListener('sop_returns_updated', refresh);
      window.clearInterval(interval);
    };
  }, [subTab, showTrackerTable, activeDept, weekStart, refreshKey]);

  useEffect(() => {
    if (subTab === 'employeeRanking' && !canViewEmployeeRanking) {
      setSubTab('tracker');
    }
  }, [subTab, canViewEmployeeRanking]);

  useEffect(() => {
    if (subTab !== 'employeeRanking' || !canViewEmployeeRanking) return;

    let alive = true;
    setRankingReviewsLoading(true);
    setRankingReviewError(null);
    api.getEmployeeRankingReviews(rankingReviewDate)
      .then((res) => {
        if (!alive) return;
        const next: Record<string, TdoEmployeeRankingReview> = {};
        res.reviews.forEach((review) => {
          next[rankingReviewKey(review.employee_name, review.reviewer)] = review;
        });
        setRankingReviews(next);
      })
      .catch((err: any) => {
        if (alive) setRankingReviewError(err.message || 'Failed to load manager reviews');
      })
      .finally(() => {
        if (alive) setRankingReviewsLoading(false);
      });

    return () => { alive = false; };
  }, [subTab, canViewEmployeeRanking, rankingReviewDate]);

  // Find column indices dynamically to be safe against sheet shifts
  const colTask = useMemo(() => {
    const idx = headers.findIndex(h => h?.toLowerCase().includes('task'));
    return idx >= 0 ? idx : 1;
  }, [headers]);

  const colFinalApproval = useMemo(() => {
    const idx = headers.findIndex(h => h?.toLowerCase().includes('spot') || h?.toLowerCase().includes('final approval'));
    return idx >= 0 ? idx : 2;
  }, [headers]);

  const colDoers = useMemo(() => {
    const idx = headers.findIndex(h => h?.toLowerCase().includes('owner') || h?.toLowerCase().includes('doers'));
    return idx >= 0 ? idx : 3;
  }, [headers]);

  const colAccess = useMemo(() => {
    const idx = headers.findIndex(h => h?.toLowerCase().includes('access'));
    return idx >= 0 ? idx : 4;
  }, [headers]);

  const colVideos = useMemo(() => {
    const idx = headers.findIndex(h => h?.toLowerCase().includes('video'));
    return idx >= 0 ? idx : 5;
  }, [headers]);

  const colDept = useMemo(() => {
    const idx = headers.findIndex(h => h?.toLowerCase().includes('department'));
    return idx >= 0 ? idx : 6;
  }, [headers]);

  const colFreq = useMemo(() => {
    const idx = headers.findIndex(h => h?.toLowerCase().includes('frequency'));
    return idx >= 0 ? idx : 7;
  }, [headers]);

  const colNotes = useMemo(() => {
    const idx = headers.findIndex(h => h?.toLowerCase().includes('notes'));
    return idx >= 0 ? idx : 8;
  }, [headers]);

  const colPriority = useMemo(() => {
    const idx = headers.findIndex(h => h?.toLowerCase().includes('priority'));
    return idx >= 0 ? idx : 9;
  }, [headers]);

  const dateStartIndex = useMemo(() => {
    if (headers.length === 0) return 10;
    return Math.max(colTask, colFinalApproval, colDoers, colAccess, colVideos, colDept, colFreq, colNotes, colPriority) + 1;
  }, [headers, colTask, colFinalApproval, colDoers, colAccess, colVideos, colDept, colFreq, colNotes, colPriority]);

  const dateHeaders = useMemo(() => {
    return STANDARD_DAY_LABELS.map((name, i) => ({
      name,
      index: dateStartIndex + i,
      // Date label (e.g. "Jul 13") from the selected week — shown like the CS view
      short: csWeekDays[i]?.short || '',
    }));
  }, [dateStartIndex, csWeekDays]);

  // Table intrinsic width in px (drives horizontal scroll + colgroup)
  const tableWidth = W_TASK + W_FINAL_APPROVAL + W_DOERS + W_ACCESS + W_VIDEOS + W_FREQ + W_NOTES + W_PRIORITY + W_STATUS + (hideDayChecklistColumns ? 0 : dateHeaders.length * W_DAY + W_TOTAL);

  // Source sheet link for the Connections tab
  const sheetOpenUrl = spreadsheetId
    ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}`
    : '';

  // Department count for the footer summary
  const deptCount = useMemo(() => {
    const set = new Set<string>();
    rows.forEach(row => set.add(row.values[colDept] || 'Unassigned'));
    createdTasks.forEach(task => set.add(task.department_name));
    return set.size;
  }, [rows, colDept, createdTasks]);

  // Continuous list of task rows in sheet order. No department section headers:
  // the filter already covers departments, and each user is scoped to their own.
  // The shared search box filters the rows client-side before they render.
  const displayRows = useMemo(() => {
    // All Departments already received one page, filtered on the server.
    const q = activeDept ? (externalSearch || '').trim().toLowerCase() : '';
    const list = q ? rows.filter(row => (row.values || []).join(' ').toLowerCase().includes(q)) : rows;
    return list.map(row => ({ data: row }));
  }, [rows, externalSearch, activeDept]);

  const isAllDepartments = !activeDept;
  const pageFilterKey = `${sheetQuery}|${activeOwner}|${activeDoer}|${activeFreq}|${activeDept}|${weekStart}`;
  const pageFilterRef = useRef(pageFilterKey);
  if (pageFilterRef.current !== pageFilterKey) {
    pageFilterRef.current = pageFilterKey;
    if (page !== 1) setPage(1);
  }
  const pageCount = isAllDepartments ? Math.max(1, Math.ceil(rowTotal / ALL_PAGE_SIZE)) : 1;
  const safePage = Math.min(page, pageCount);
  const pagedRows = displayRows;
  const tableScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);
  useEffect(() => {
    tableScrollRef.current?.scrollTo({ top: 0 });
  }, [safePage, activeDept]);

  const taskCount = displayRows.length + createdTasks.length;

  const setRankingReviewDraft = (employeeName: string, reviewer: string, patch: Partial<TdoEmployeeRankingReview>) => {
    const key = rankingReviewKey(employeeName, reviewer);
    setRankingReviews(prev => ({
      ...prev,
      [key]: {
        ...(prev[key] || emptyRankingReview(rankingReviewDate, employeeName, reviewer)),
        ...patch,
        review_date: rankingReviewDate,
        employee_name: employeeName,
        reviewer,
      },
    }));
  };

  const saveRankingReview = async (employeeName: string, reviewer: string) => {
    const key = rankingReviewKey(employeeName, reviewer);
    const review = rankingReviews[key] || emptyRankingReview(rankingReviewDate, employeeName, reviewer);
    const payload: TdoEmployeeRankingReview = {
      ...review,
      review_date: rankingReviewDate,
      employee_name: employeeName,
      reviewer,
      redo_tasks: Math.max(0, Number(review.redo_tasks) || 0),
      refused_tasks: Math.max(0, Number(review.refused_tasks) || 0),
      repeated_reminders: Math.max(0, Number(review.repeated_reminders) || 0),
      notes: review.notes || '',
    };

    setRankingReviewSaving(key);
    setRankingReviewError(null);
    try {
      const res = await api.updateEmployeeRankingReview(payload);
      setRankingReviews(prev => ({ ...prev, [key]: res.review }));
    } catch (err: any) {
      setRankingReviewError(err.message || 'Failed to save manager review');
    } finally {
      setRankingReviewSaving(current => current === key ? null : current);
    }
  };

  const handleCellToggle = async (sheetRow: number, colIndex: number, currentValue: string) => {
    if (!canEditNow()) return;

    const cellKey = `${sheetRow}-${colIndex}`;
    const isChecked = currentValue.toUpperCase() === 'TRUE';
    const newValue = isChecked ? 'FALSE' : 'TRUE';

    setUpdatingCells(prev => new Set(prev).add(cellKey));

    // Optimistic update
    setRows(prevRows => prevRows.map(r => {
      if (r.sheet_row === sheetRow) {
        const newValues = [...r.values];
        newValues[colIndex] = newValue;
        return { ...r, values: newValues };
      }
      return r;
    }));

    try {
      await api.updateTdoSopCell({
        sheet_row: sheetRow,
        col_index: colIndex,
        value: newValue
      });
    } catch (err) {
      if (!canEditNow()) return;
      console.error('Failed to update cell:', err);
      // Revert on failure
      setRows(prevRows => prevRows.map(r => {
        if (r.sheet_row === sheetRow) {
          const newValues = [...r.values];
          newValues[colIndex] = currentValue;
          return { ...r, values: newValues };
        }
        return r;
      }));
      alert('Failed to update. Please try again.');
    } finally {
      if (mountedRef.current) setUpdatingCells(prev => {
        const next = new Set(prev);
        next.delete(cellKey);
        return next;
      });
    }
  };

  const handleFrequencyChange = async (sheetRow: number, currentValue: string, newValue: string) => {
    if (!canEditNow() || newValue === currentValue) return;

    const cellKey = `${sheetRow}-${colFreq}`;
    setUpdatingCells(prev => new Set(prev).add(cellKey));

    // Optimistic update
    setRows(prevRows => prevRows.map(r => {
      if (r.sheet_row === sheetRow) {
        const newValues = [...r.values];
        newValues[colFreq] = newValue;
        return { ...r, values: newValues };
      }
      return r;
    }));

    try {
      await api.updateTdoSopTextCell({
        sheet_row: sheetRow,
        col_index: colFreq,
        value: newValue
      });
    } catch (err) {
      if (!canEditNow()) return;
      console.error('Failed to update frequency:', err);
      // Revert on failure
      setRows(prevRows => prevRows.map(r => {
        if (r.sheet_row === sheetRow) {
          const newValues = [...r.values];
          newValues[colFreq] = currentValue;
          return { ...r, values: newValues };
        }
        return r;
      }));
      alert('Failed to update frequency. Please try again.');
    } finally {
      if (mountedRef.current) setUpdatingCells(prev => {
        const next = new Set(prev);
        next.delete(cellKey);
        return next;
      });
    }
  };

  const handlePriorityChange = async (taskName: string, newValue: string) => {
    if (!canEditNow() || !taskName.trim()) return;

    const key = taskName.trim().toLowerCase();
    const oldValue = taskPriorities[key] || 'Medium';
    if (newValue === oldValue) return;

    setTaskPriorities(prev => ({ ...prev, [key]: newValue }));
    const cellKey = `pri-${key}`;
    setUpdatingCells(prev => new Set(prev).add(cellKey));

    try {
      await api.updateTdoSopPriority({
        task_key: key,
        priority: newValue,
      });
    } catch (err) {
      if (!canEditNow()) return;
      console.error('Failed to update priority:', err);
      setTaskPriorities(prev => ({ ...prev, [key]: oldValue }));
      alert('Failed to update priority. Please try again.');
    } finally {
      if (mountedRef.current) setUpdatingCells(prev => {
        const next = new Set(prev);
        next.delete(cellKey);
        return next;
      });
    }
  };

  const getFreqColor = (freq: string) => {
    const f = freq.toLowerCase();
    if (f.includes('daily')) return 'bg-green-500/15 text-green-400 border-green-500/25';
    if (f.includes('week')) return 'bg-blue-500/15 text-blue-400 border-blue-500/25';
    if (f.includes('month')) return 'bg-purple-500/15 text-purple-400 border-purple-500/25';
    if (f.includes('need')) return 'bg-red-500/15 text-red-400 border-red-500/25';
    return 'bg-dark-bg3 text-dark-text2 border-dark-border';
  };

  const isTickedValue = (value: string) => {
    const normalized = value.trim().toUpperCase();
    return normalized === 'TRUE' || normalized === 'YES' || normalized === '1' || normalized === 'CHECKED';
  };

  const getRowDayTotal = (row: RowData) => {
    if (row.values[colDept] === 'Customer Service') {
      const taskName = (row.values[colTask] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const m = csMetrics.find((m: any) => m.label.toLowerCase().replace(/[^a-z0-9]/g, '') === taskName);
      if (m && m.type === 'data') {
        return m.total;
      }
    }
    return dateHeaders.reduce((total, header) => total + (isTickedValue(row.values[header.index] || '') ? 1 : 0), 0);
  };

  const renderDayTick = (row: RowData, colIdx: number, dayName: string) => {
    if (row.values[colDept] === 'Customer Service') {
      const taskName = (row.values[colTask] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const csMetric = csMetrics.find((m: any) => m.label.toLowerCase().replace(/[^a-z0-9]/g, '') === taskName);
      
      if (csMetric && csMetric.type === 'data') {
        const dayIdx = colIdx - dateStartIndex;
        const dayData = csMetric.days[dayIdx];
        if (!dayData || dayData.value === null) {
          return <div className="text-center text-dark-text3 py-3 font-semibold opacity-40">—</div>;
        }
        const v = dayData.value ?? 0;
        const ppl = dayData.people ?? [];
        return (
          <div className="flex flex-col items-center py-3 gap-1.5 px-1">
            <span className={`text-[15px] font-bold tabular-nums leading-none ${v > 0 ? 'text-dark-text' : 'text-dark-text3/50'}`}>{v}</span>
            {ppl.length > 0 && (
              <div className="w-full flex flex-col gap-1">
                {ppl.map((p: any, i: number) => (
                  <div key={i} title={`${p.name}: ${p.count}`} className="flex items-center justify-between gap-1.5 rounded-md bg-indigo-500/10 border border-indigo-500/20 pl-2 pr-1 py-[3px]">
                    <span className="text-[10.5px] leading-none text-indigo-200/90 capitalize truncate">{p.name}</span>
                    <span className="text-[10.5px] leading-none font-bold text-indigo-50 tabular-nums bg-indigo-500/30 rounded px-1.5 py-[3px] min-w-[18px] text-center">{p.count}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      }
    }

    const val = row.values[colIdx] || '';
    const isChecked = isTickedValue(val);
    const cellKey = `${row.sheet_row}-${colIdx}`;
    const isUpdating = updatingCells.has(cellKey);
    const disabled = !canEditSheet || isUpdating;

    return (
      <div className="flex justify-center items-center w-full py-3" title={dayName}>
        <input
          type="checkbox"
          checked={isChecked}
          disabled={disabled}
          onChange={() => handleCellToggle(row.sheet_row, colIdx, val)}
          className={`w-[16px] h-[16px] rounded border-dark-border2 bg-dark-bg accent-indigo-500 ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer opacity-90'}`}
        />
      </div>
    );
  };

  /* The tracker row → task adaptation lives in `components/sop/trackerTasks`
     so the SOP dashboard's First Overview picker builds its department tasks
     from the SAME function this table opens its popups with. Two copies would
     have meant a task described one way here and another way there. */
  const rowToSopTask = (row: RowData): SopTask =>
    trackerRowToSopTask(row, {
      task: colTask,
      finalApproval: colFinalApproval,
      doers: colDoers,
      access: colAccess,
      videos: colVideos,
      department: colDept,
      frequency: colFreq,
      notes: colNotes,
      priority: colPriority,
    });

  const displayLoading = isCustomerService || isAiTeam ? childLoading : loading;
  const displayLastUpdated = isCustomerService || isAiTeam ? childLastUpdated : lastUpdated;
  const syncedLabel = !isCustomerService && !isAiTeam ? formatTrackerSyncedAt(syncedAt) : '';

  const handleRefresh = () => {
    if (!refreshAccessRef.current) return;
    if (isCustomerService || isAiTeam) {
      setGlobalRefreshTrigger(prev => prev + 1);
    } else {
      fetchData(true);
    }
  };

  return (
    <div className={embedded ? "flex h-full flex-col overflow-hidden" : "p-6 flex flex-col h-full overflow-hidden"}>
      {/* Header */}
      {!embedded && (
      <div className={grouped ? "contents" : "flex items-center justify-between mb-4 shrink-0"}>
        <ListingPageTitle><div className="flex items-center space-x-3">
          <div className="p-2 bg-indigo-500/10 rounded-lg">
            <ClipboardList className="w-6 h-6 text-indigo-400" />
          </div>
          <div>
            <PanelTitle className="text-xl font-bold text-dark-text">Employee Productivity</PanelTitle>
            <p className="text-sm text-dark-text2">Responsibility Tracker</p>
          </div>
        </div></ListingPageTitle>

        <ListingToolbar><div className="flex flex-col items-end gap-2">
          <div className="flex items-center space-x-3">
            {/* All Departments week toggle (same behaviour as the CS one below) */}
            {!grouped && subTab === 'tracker' && activeDept === '' && (
              <div className="flex items-center rounded-lg border border-dark-border bg-dark-bg overflow-hidden">
                <button
                  onClick={() => setWeekStart(todayMonday)}
                  className={`px-3 py-1.5 text-xs font-medium transition-colors ${weekStart === todayMonday ? 'bg-dark-accent text-white' : 'text-dark-text3 hover:text-dark-text2 hover:bg-dark-bg3/60'}`}
                >
                  This Week
                </button>
                <button
                  onClick={() => setWeekStart(addDays(todayMonday, -7))}
                  className={`px-3 py-1.5 text-xs font-medium border-l border-dark-border transition-colors ${weekStart === addDays(todayMonday, -7) ? 'bg-dark-accent text-white' : 'text-dark-text3 hover:text-dark-text2 hover:bg-dark-bg3/60'}`}
                >
                  Previous Week
                </button>
              </div>
            )}
            {/* Portal target: CS week toggle renders here, inline with the other controls */}
            <div id="dashboard-controls-right" className="flex items-center"></div>
            {subTab === 'tracker' && isAdmin && externalOwner === undefined && (
              <div className="flex items-center gap-2 mr-2 border-r border-dark-border pr-4">
                <FilterDropdown
                  value={activeOwner}
                  onChange={(e) => setActiveOwner(e.target.value)}
                  className="bg-dark-bg border border-dark-border text-dark-text2 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-indigo-500/50"
                >
                  <option value="">{isAiTeam ? 'All Owners' : 'All Approvers'}</option>
                  {(isAiTeam ? aiFilters.owners : availableFilters.owners).map(o => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </FilterDropdown>
                {!isAiTeam && (
                  <FilterDropdown
                    value={activeDoer}
                    onChange={(e) => setActiveDoer(e.target.value)}
                    className="bg-dark-bg border border-dark-border text-dark-text2 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-indigo-500/50"
                  >
                    <option value="">All Doers</option>
                    {availableFilters.doers.map(d => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </FilterDropdown>
                )}
                <FilterDropdown
                  value={activeFreq}
                  onChange={(e) => setActiveFreq(e.target.value)}
                  className="bg-dark-bg border border-dark-border text-dark-text2 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-indigo-500/50"
                >
                  <option value="">All Frequencies</option>
                  {(isAiTeam ? aiFilters.frequencies : availableFilters.frequencies).map(f => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </FilterDropdown>
                {(activeOwner || activeDoer || activeFreq) && (
                  <button
                    onClick={() => { setActiveOwner(''); setActiveDoer(''); setActiveFreq(''); }}
                    className="text-[11px] text-indigo-400 hover:text-indigo-300 font-medium ml-1"
                  >
                    Clear
                  </button>
                )}
              </div>
            )}

            {subTab === 'tracker' && syncedLabel && (
              <span className="text-[10px] text-dark-text3">
                Synced {syncedLabel}
              </span>
            )}
            {subTab === 'tracker' && !syncedLabel && displayLastUpdated && (
              <span className="text-[10px] text-dark-text3">
                Updated {displayLastUpdated.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
            {subTab === 'tracker' && (
              <button aria-busy={Boolean(displayLoading)}
                onClick={handleRefresh}
                disabled={displayLoading}
                className="btn-primary disabled:opacity-50"
                title="Refresh Data"
              >
                <RefreshCcw size={11} />
                {displayLoading ? 'Refreshing...' : 'Refresh'}
              </button>
            )}
          </div>
        </div></ListingToolbar>
      </div>
      )}

      {/* Sub-tabs (standard dashboard pattern) */}
      {!embedded && !inPanel && (
      <div className="flex gap-1 border-b border-dark-border shrink-0">
        {mainTabs.map(t => (
          <button
            key={t}
            onClick={() => setSubTab(t)}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors ${
              subTab === t
                ? 'bg-dark-bg2 text-dark-text border border-dark-border border-b-dark-bg2 -mb-px'
                : 'text-dark-text3 hover:text-dark-text2'
            }`}
          >
            {t === 'tracker' ? 'Responsibility Tracker' : t === 'hourly' ? 'Hourly' : t === 'employeeRanking' ? 'Employee Ranking' : 'Connections'}
          </button>
        ))}
      </div>
      )}

      {/* ============== RESPONSIBILITY TRACKER TAB ============== */}
      {subTab === 'tracker' && (
        <div className={`flex-1 flex flex-col min-h-0 ${embedded ? "" : "pt-4"}`}>
          {/* Admin Filters */}
          {isAdmin && !embedded && (
            <div className="flex flex-col gap-3 mb-4 shrink-0 max-w-full overflow-hidden">
              {/* Department Pins */}
              <div className="flex items-center overflow-x-auto custom-scrollbar pb-2 max-w-full">
                <div className="flex items-center rounded-lg border border-dark-border overflow-hidden shrink-0">
                  <button
                    onClick={() => setActiveDept('')}
                    className={`px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                      activeDept === '' ? 'bg-dark-accent text-white' : 'bg-dark-bg2 text-dark-text3 hover:text-dark-text2'
                    }`}
                  >
                    All Departments
                  </button>
                  {Array.from(new Set(['Customer Service', 'AI Team', 'Content', ...availableFilters.departments])).map(d => (
                    <button
                      key={d}
                      onClick={() => setActiveDept(d)}
                      className={`px-3.5 py-2 text-xs font-medium border-l border-dark-border transition-colors whitespace-nowrap ${
                        activeDept === d ? 'bg-dark-accent text-white' : 'bg-dark-bg2 text-dark-text3 hover:text-dark-text2'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {created.error && <div role="alert" className="mb-2 rounded-lg border border-amber-500/20 bg-amber-500/5 px-4 py-2 text-xs text-dark-text2">Created tasks could not be loaded: {created.error} <button onClick={created.refresh} className="ml-2 text-dark-accent underline">Retry</button></div>}
          <PageLoadingBoundary skeletonKey="tdo_sop" contentOnly loading={!isCustomerService && !isAiTeam && loading && rows.length === 0 && createdTasks.length === 0} error={!isCustomerService && !isAiTeam && !!error && rows.length === 0 && createdTasks.length === 0} name="SOP tracker" variant="table" scope={embedded ? "local" : "page"}>
          {activeDept === 'Customer Service' ? (
            <CustomerServiceDashboard
              canOpenDetails={canOpenDetails} canDeleteTasks={canDeleteTasks}
              canEdit={canEditSheet}
              finalApproval={activeOwner}
              doer={activeDoer}
              frequency={activeFreq}
              refreshTrigger={globalRefreshTrigger}
              onLoadingChange={setChildLoading}
              onLastUpdatedChange={setChildLastUpdated}
              hideHeaderControls={embedded || grouped}
              hideDayChecklistColumns={hideDayChecklistColumns}
              onOpenSopTask={onOpenSopTask}
              externalWeekStart={weekStart}
              onExternalWeekStartChange={setWeekStart}
              createdTasks={createdTasks}
            />
          ) : isAiTeam ? (
            /* Dedicated AI Team sheet (own tab in the Tracker spreadsheet) */
            <AiTeamDashboard
              canOpenDetails={canOpenDetails} canDeleteTasks={canDeleteTasks} canViewHourlyLog={canViewHourlyLog}
              canEdit={isAdmin && canEditTracker}
              canRefresh={canRefresh}
              owner={activeOwner}
              frequency={activeFreq}
              onFiltersLoaded={setAiFilters}
              refreshTrigger={globalRefreshTrigger}
              onLoadingChange={setChildLoading}
              onLastUpdatedChange={setChildLastUpdated}
              onOpenSopTask={onOpenSopTask}
              createdTasks={createdTasks}
              search={externalSearch}
            />
          ) : loading && rows.length === 0 && createdTasks.length === 0 ? null : error && rows.length === 0 && createdTasks.length === 0 ? (
            <PageLoadError name="SOP tracker" message={error} onRetry={() => void fetchData()} retrying={loading} />
          ) : rows.length === 0 && createdTasks.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <ClipboardList className="w-12 h-12 text-dark-text3 mb-4" />
              <h3 className="text-lg font-medium text-dark-text mb-2">No Tasks Found</h3>
              <p className="text-dark-text2">
                {isAdmin ? "Try adjusting your filters." : "Your department currently has no tasks assigned in the SOP tracker."}
              </p>
            </div>
          ) : (
            <div className="card p-0 overflow-hidden flex flex-col h-full bg-dark-bg2 border border-dark-border rounded-xl shadow-lg shadow-black/20">
              {(error || sheetWarning) && <div role="alert" className="border-b border-amber-500/20 bg-amber-500/5 px-4 py-2 text-xs text-dark-text2">{error ? `The SOP sheet could not be refreshed. ${error}` : sheetWarning} <button disabled={loading} onClick={() => fetchData(true)} className="ml-2 text-dark-accent underline disabled:opacity-50">Retry</button></div>}
              <div ref={tableScrollRef} className="flex-1 overflow-auto custom-scrollbar relative">
                <ColorableTable id="TdoSopPage-1"><table data-fixed-columns className="sop-tracker-table text-xs text-left border-separate border-spacing-0 table-fixed" style={{ width: tableWidth, minWidth: tableWidth }}>
                  <colgroup>
                    <col style={{ width: W_TASK }} />
                    <col style={{ width: W_FINAL_APPROVAL }} />
                    <col style={{ width: W_DOERS }} />
                    <col style={{ width: W_ACCESS }} />
                    <col style={{ width: W_VIDEOS }} />
                    <col style={{ width: W_FREQ }} />
                    <col style={{ width: W_NOTES }} />
                    <col style={{ width: W_PRIORITY }} />
                    <col style={{ width: W_STATUS }} />
                    {!hideDayChecklistColumns && dateHeaders.map((h) => (
                      <col key={h.index} style={{ width: W_DAY }} />
                    ))}
                    {!hideDayChecklistColumns && <col style={{ width: W_TOTAL }} />}
                  </colgroup>
                  <thead className="text-[10px] text-dark-text3 uppercase tracking-wide bg-dark-bg2 sticky top-0 z-40 border-b-2 border-dark-border2">
                    <tr>
                      <th data-sop-align="start" className={`px-2 py-2.5 font-semibold text-left sticky left-0 bg-dark-bg2 z-50 ${CELL_BORDER}`}>
                        {headers[colTask] || 'Task / Responsibility'}
                      </th>
                      <th data-sop-align="start" className={`px-2 py-2.5 font-semibold text-left sticky bg-dark-bg2 z-50 ${CELL_BORDER}`} style={{ left: W_TASK }}>
                        {headers[colFinalApproval] || 'Final Approval'}
                      </th>
                      <th data-sop-align="start" className={`px-2 py-2.5 font-semibold text-left sticky bg-dark-bg2 z-50 ${CELL_BORDER}`} style={{ left: W_TASK + W_FINAL_APPROVAL, boxShadow: "6px 0 8px -6px rgba(15,23,42,0.18)" }}>
                        {headers[colDoers] || 'Doers'}
                      </th>
                      <th data-sop-align="start" className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>{headers[colAccess] || 'Access Requirements'}</th>
                      <th className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>{headers[colVideos] || 'Videos'}</th>
                      <th className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>{headers[colFreq] || 'Frequency'}</th>
                      <th data-sop-align="start" className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>{headers[colNotes] || 'Notes'}</th>
                      <th className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>Priority</th>
                      <th className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>Status</th>
                      {!hideDayChecklistColumns && dateHeaders.map((header) => (
                        <th key={header.index} className={`px-2 py-2.5 font-semibold text-center whitespace-nowrap ${CELL_BORDER}`}>
                          <div className="text-dark-text2 leading-tight tracking-normal">{header.name}</div>
                          {header.short && (
                            <div className="text-[9px] font-normal normal-case text-dark-text3 leading-tight mt-0.5">{header.short}</div>
                          )}
                        </th>
                      ))}
                      {!hideDayChecklistColumns && <th className="px-2 py-2.5 font-semibold text-center whitespace-nowrap text-dark-text2">Total</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {(!isAllDepartments || safePage === 1) && <DepartmentTaskRows
                      canOpenDetails={canOpenDetails} canDelete={canDeleteTasks}
                      tasks={createdTasks}
                      columns={TRACKER_TASK_COLUMNS}
                      trailingColumns={hideDayChecklistColumns ? 1 : dateHeaders.length + 2}
                      departmentName={selectedDepartment || activeDept}
                      ownerOptions={availableFilters.owners}
                      canEdit={canEditSheet}
                      onUpdateTask={async (taskId, patch) => {
                        if (!canEditNow()) return;
                        await api.customTasks.update(taskId, patch);
                        if (canEditNow()) window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
                      }}
                    />}
                    <TableLoadingBoundary loading={Boolean(displayLoading && displayRows.length === 0 && createdTasks.length === 0)} colSpan={hideDayChecklistColumns ? 9 : 9 + dateHeaders.length + 1} skeleton={<PageSkeleton name="Sheet tasks" variant="detail" className="!min-h-0 !h-auto"><div className="flex w-full items-center gap-4 py-3"><SkBlock width="18%" height={10} /><SkBlock width="32%" height={10} /><SkBlock width="24%" height={10} /><SkBlock width="18%" height={22} /></div></PageSkeleton>}>
                    {pagedRows.map((item) => {
                      const row = item.data;
                      return (
                        <tr key={`row-${row.sheet_row}`} className="group hover:bg-dark-bg3/50 border-b border-dark-border/50 transition-colors h-10">
                          {/* Fixed slots keep task names, badges and reviewers aligned down the sheet. */}
                          <td data-sop-align="start" className={`px-2 py-2 align-top font-medium text-dark-text sticky left-0 bg-dark-bg2 group-hover:bg-dark-bg3 z-20 transition-colors ${CELL_BORDER}`}>
                            <div className="sop-task-cell">
                              {onOpenSopTask && canOpenDetails ? (
                                <button
                                  type="button"
                                  onClick={(event) => { event.stopPropagation(); onOpenSopTask(rowToSopTask(row)); }}
                                  className="min-w-0 truncate text-left font-semibold text-dark-text transition-colors hover:text-indigo-400 cursor-pointer"
                                  title={row.values[colTask]}
                                >
                                  {row.values[colTask] || `Task ${row.sheet_row}`}
                                </button>
                              ) : (
                                <SopCellPreview value={row.values[colTask]} />
                              )}
                              {row.values[colDept] === 'Customer Service' && (() => {
                                const taskName = (row.values[colTask] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                                const m = csMetrics.find((m: any) => m.label.toLowerCase().replace(/[^a-z0-9]/g, '') === taskName);
                                if (m && m.type === 'data') {
                                  const pending = m.status === 'pending';
                                  return (
                                    <span
                                      title={pending ? 'Automatic — data source not wired yet (shows 0 for now)' : 'Automatic number pulled from a live source'}
                                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-semibold border ${
                                        pending
                                          ? 'bg-amber-900/40 text-amber-400 border-amber-800'
                                          : 'bg-green-600 text-white border-green-700'
                                      }`}
                                    >
                                      <Zap size={9} /> {pending ? 'AUTO • pending' : 'AUTO'}
                                    </span>
                                  );
                                }
                                if (m && m.type === 'checkbox') {
                                  return (
                                    <span title="Manual — tick each day" className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-semibold border bg-dark-accent text-white border-dark-accent">
                                      <Hand size={9} /> MANUAL
                                    </span>
                                  );
                                }
                                return null;
                              })()}
                            </div>
                          </td>
                          <td data-sop-align="start" className={`px-2 py-2 align-top sticky bg-dark-bg2 group-hover:bg-dark-bg3 z-20 transition-colors ${CELL_BORDER}`} style={{ left: W_TASK }}>
                            {row.values[colFinalApproval] ? (
                              <div className="sop-person-cell">
                                <div className="w-6 h-6 rounded-full bg-indigo-500/20 flex items-center justify-center text-indigo-300 text-[10px] font-bold shrink-0">
                                  {row.values[colFinalApproval].charAt(0).toUpperCase()}
                                </div>
                                <SopCellPreview value={row.values[colFinalApproval]} list />
                              </div>
                            ) : null}
                          </td>
                          <td data-sop-align="start" className={`px-2 py-2 align-top sticky bg-dark-bg2 group-hover:bg-dark-bg3 z-20 transition-colors ${CELL_BORDER}`} style={{ left: W_TASK + W_FINAL_APPROVAL, boxShadow: "6px 0 8px -6px rgba(15,23,42,0.18)" }}>
                            <SopCellPreview value={row.values[colDoers]} list />
                          </td>
                          <td data-sop-align="start" className={`px-2 py-2 align-top text-dark-text2 ${CELL_BORDER}`}>
                            <SopCellPreview value={row.values[colAccess]} list />
                          </td>
                          <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                            {row.values[colVideos] && (
                              <a
                                href={row.values[colVideos]}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center text-indigo-400 hover:text-indigo-300"
                              >
                                <ExternalLink className="w-3 h-3 mr-1 shrink-0" />
                                Watch
                              </a>
                            )}
                          </td>
                          <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                            {canEditSheet ? (
                              <FreqDropdown
                                value={row.values[colFreq] || ''}
                                options={FREQUENCY_OPTIONS}
                                getColor={getFreqColor}
                                busy={updatingCells.has(`${row.sheet_row}-${colFreq}`)}
                                onSave={(val) => handleFrequencyChange(row.sheet_row, row.values[colFreq] || '', val)}
                              />
                            ) : (
                              <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none whitespace-nowrap ${getFreqColor(row.values[colFreq] || '')}`}>
                                {row.values[colFreq] || 'Unknown'}
                              </span>
                            )}
                          </td>
                          <td data-sop-align="start" className={`px-2 py-2 align-top text-dark-text2 ${CELL_BORDER}`}>
                            <SopCellPreview value={row.values[colNotes]} />
                          </td>
                          <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                            {(() => {
                              const taskName = row.values[colTask] || '';
                              const taskKey = taskName.trim().toLowerCase();
                              const currentPri = taskPriorities[taskKey] || 'Medium';
                              return canEditSheet ? (
                                <PriorityDropdown
                                  value={currentPri}
                                  options={PRIORITY_OPTIONS}
                                  getColor={getPriorityColor}
                                  busy={updatingCells.has(`pri-${taskKey}`)}
                                  onSave={(val) => handlePriorityChange(taskName, val)}
                                />
                              ) : (
                                <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide leading-none whitespace-nowrap ${getPriorityColor(currentPri)}`}>
                                  {currentPri}
                                </span>
                              );
                            })()}
                          </td>
                          <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                            {(() => {
                              const taskName = (row.values[colTask] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                              const metric = csMetrics.find(m => m.label.toLowerCase().replace(/[^a-z0-9]/g, '') === taskName);
                              return metric?.compliance ? <SopComplianceStatus compliance={metric.compliance} /> : <span className="text-dark-text3">—</span>;
                            })()}
                          </td>
                          {/* Saved day tick marks */}
                          {!hideDayChecklistColumns && dateHeaders.map((header) => (
                            <td key={header.index} className={`p-0 align-middle ${CELL_BORDER}`}>
                              {renderDayTick(row, header.index, header.name)}
                            </td>
                          ))}
                          {!hideDayChecklistColumns && <td className="px-2 py-2 align-middle text-center font-semibold text-dark-text">
                            {(() => {
                              if (row.values[colDept] === 'Customer Service') {
                                const taskName = (row.values[colTask] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                                const m = csMetrics.find((m: any) => m.label.toLowerCase().replace(/[^a-z0-9]/g, '') === taskName);
                                if (m && m.type === 'checkbox') {
                                  return <span className="text-indigo-300 font-semibold">{m.total}<span className="text-dark-text3 font-normal">/{dateHeaders.length}</span></span>;
                                }
                                if (m && m.type === 'data') {
                                  return <span className={`font-bold ${(m.total ?? 0) > 0 ? 'text-emerald-400' : 'text-dark-text3'}`}>{m.total}</span>;
                                }
                              }
                              return getRowDayTotal(row);
                            })()}
                          </td>}
                        </tr>
                      );
                    })}
                  </TableLoadingBoundary></tbody>
                </table></ColorableTable>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t border-dark-border bg-dark-bg2 shrink-0 text-[11px] text-dark-text3">
                <span>
                  {isAllDepartments && rowTotal > 0 ? (
                    <>
                      Showing <span className="font-medium text-dark-text">{(safePage - 1) * ALL_PAGE_SIZE + 1}–{Math.min(safePage * ALL_PAGE_SIZE, rowTotal)}</span> of{' '}
                      <span className="font-medium text-dark-text">{rowTotal}</span> sheet tasks
                      {createdTasks.length > 0 ? <> · {createdTasks.length} created</> : null}
                      {syncedLabel ? <> · Synced {syncedLabel}</> : null}
                    </>
                  ) : (
                    <>
                      <span className="font-medium text-dark-text">{taskCount}</span> {taskCount === 1 ? 'task' : 'tasks'} across{' '}
                      <span className="font-medium text-dark-text">{deptCount}</span> {deptCount === 1 ? 'department' : 'departments'}
                    </>
                  )}
                </span>
                {isAllDepartments ? (
                  <div className="flex items-center gap-2">
                    <button type="button" aria-label="Previous page" disabled={safePage <= 1} onClick={() => setPage(value => Math.max(1, value - 1))} className="tdo-pager-btn">
                      <ChevronLeft size={14} />
                    </button>
                    <span>Page {safePage} of {pageCount}</span>
                    <button type="button" aria-label="Next page" disabled={safePage >= pageCount} onClick={() => setPage(value => value + 1)} className="tdo-pager-btn">
                      <ChevronRight size={14} />
                    </button>
                  </div>
                ) : (
                  <span className="text-dark-text3">{syncedLabel ? `Synced ${syncedLabel} · manual ticks saved` : 'Synced from Google Sheets - manual ticks saved'}</span>
                )}
              </div>
            </div>
          )}
          </PageLoadingBoundary>
        </div>
      )}


      {/* ============== EMPLOYEE RANKING TAB ============== */}
      {subTab === 'employeeRanking' && canViewEmployeeRanking && (
        <div className="flex-1 min-h-0 overflow-auto custom-scrollbar pt-4">
          <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-4">
            <div className="card border-dark-border bg-dark-bg2 p-4">
              <div className="mb-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <TrendingUp size={15} className="text-indigo-400" />
                  <h3 className="text-sm font-semibold text-dark-text">Employee Ranking Trend</h3>
                </div>
                <span className="rounded-md border border-indigo-500/20 bg-indigo-500/10 px-2 py-1 text-[10px] font-semibold text-indigo-300">This Week</span>
              </div>
              <div className="h-[320px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={EMPLOYEE_RANKING_CHART} margin={{ top: 10, right: 20, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.12)" vertical={false} />
                    <XAxis dataKey="day" tick={{ fill: 'rgb(var(--text-secondary))', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fill: 'rgb(var(--text-secondary))', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <Tooltip
                      cursor={{ fill: 'rgba(99,102,241,0.08)' }}
                      contentStyle={{ background: '#111827', border: '1px solid #293244', borderRadius: 8, color: '#e5e7eb' }}
                      labelStyle={{ color: '#c7d2fe' }}
                    />
                    <Legend wrapperStyle={{ color: 'rgb(var(--text-secondary))', fontSize: 11 }} />
                    <Bar dataKey="Abhishek" fill="#818cf8" radius={[5, 5, 0, 0]} />
                    <Bar dataKey="Keshav" fill="#22d3ee" radius={[5, 5, 0, 0]} />
                    <Bar dataKey="Shailesh" fill="#34d399" radius={[5, 5, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3">
              {EMPLOYEE_RANKINGS.map((employee, index) => (
                <div key={employee.name} className="card border-dark-border bg-dark-bg2 p-4">
                  <div className="mb-3 flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-indigo-500/25 bg-indigo-500/10 text-sm font-bold text-indigo-200">
                        {index + 1}
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-bold text-dark-text">{employee.name}</div>
                        <div className="truncate text-[11px] text-dark-text3">{employee.role}</div>
                      </div>
                    </div>
                    <Award size={17} className={index === 0 ? 'text-amber-300' : 'text-dark-text3'} />
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-lg border border-dark-border bg-dark-bg px-3 py-2">
                      <div className="text-[10px] uppercase tracking-wide text-dark-text3">Score</div>
                      <div className="mt-1 text-lg font-bold text-dark-text">{employee.score}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border bg-dark-bg px-3 py-2">
                      <div className="text-[10px] uppercase tracking-wide text-dark-text3">Completed</div>
                      <div className="mt-1 text-lg font-bold text-emerald-300">{employee.completed}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border bg-dark-bg px-3 py-2">
                      <div className="text-[10px] uppercase tracking-wide text-dark-text3">Hours</div>
                      <div className="mt-1 text-lg font-bold text-cyan-300">{employee.hours}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border bg-dark-bg px-3 py-2">
                      <div className="text-[10px] uppercase tracking-wide text-dark-text3">Accuracy</div>
                      <div className="mt-1 text-lg font-bold text-indigo-300">{employee.accuracy}%</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-4 card border-dark-border bg-dark-bg2 p-0 overflow-hidden">
            <div className="border-b border-dark-border px-4 py-3 flex items-center gap-2">
              <Users size={14} className="text-indigo-400" />
              <h3 className="text-sm font-semibold text-dark-text">Ranking Details</h3>
            </div>
            <ColorableTable id="TdoSopPage-2"><table className="w-full text-xs">
              <thead className="text-[10px] uppercase tracking-wide text-dark-text3">
                <tr className="border-b-2 border-dark-border">
                  <th className="px-2 py-2.5 text-left font-semibold">Rank</th>
                  <th className="px-2 py-2.5 text-left font-semibold">Employee</th>
                  <th className="px-2 py-2.5 text-center font-semibold">Score</th>
                  <th className="px-2 py-2.5 text-center font-semibold">Completed</th>
                  <th className="px-2 py-2.5 text-center font-semibold">Hours</th>
                  <th className="px-2 py-2.5 text-center font-semibold">Accuracy</th>
                </tr>
              </thead>
              <tbody>
                {EMPLOYEE_RANKINGS.map((employee, index) => (
                  <tr key={employee.name} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
                    <td className="px-2 py-2 font-bold text-indigo-300">#{index + 1}</td>
                    <td className="px-2 py-2 font-semibold text-dark-text">{employee.name}</td>
                    <td className="px-2 py-2 text-center font-bold text-dark-text">{employee.score}</td>
                    <td className="px-2 py-2 text-center text-emerald-300 font-semibold">{employee.completed}</td>
                    <td className="px-2 py-2 text-center text-cyan-300 font-semibold">{employee.hours}</td>
                    <td className="px-2 py-2 text-center text-indigo-300 font-semibold">{employee.accuracy}%</td>
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>

          <div className="mt-4 card border-dark-border bg-dark-bg2 p-0 overflow-hidden">
            <div className="flex flex-col gap-3 border-b border-dark-border px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-center gap-2">
                <ClipboardList size={14} className="text-indigo-400" />
                <div>
                  <h3 className="text-sm font-semibold text-dark-text">Friday Manager Review</h3>
                  <div className="text-[11px] text-dark-text3">Prerna and Yash can record weekly feedback for the three employees.</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-dark-text3">Meeting Date</span>
                <TemplateDateControls
                  presets={([["This Friday", thisFriday], ["Last Friday", addDays(thisFriday, -7)]] as const).map(([label, date]) => ({
                    key: label, label, active: date === rankingReviewDate, onSelect: () => setRankingReviewDate(date),
                  }))}
                  dateRange={{
                    startDate: rankingReviewDate, endDate: "", ariaLabel: "Meeting date", singleDate: true,
                    iconOnly: false, presetsInCalendar: true, onChange: date => setRankingReviewDate(date || thisFriday),
                  }}
                />
              </div>
            </div>
            {rankingReviewError && (
              <div className="border-b border-red-500/20 bg-red-500/10 px-4 py-2 text-xs text-red-300">{rankingReviewError}</div>
            )}
            <div className="overflow-x-auto custom-scrollbar">
              <ColorableTable id="TdoSopPage-3"><table className="w-full min-w-[980px] text-xs">
                <thead className="text-[10px] uppercase tracking-wide text-dark-text3">
                  <tr className="border-b-2 border-dark-border">
                    <th className="px-2 py-2.5 text-left font-semibold">Employee</th>
                    <th className="px-2 py-2.5 text-left font-semibold">Reviewer</th>
                    <th className="px-2 py-2.5 text-center font-semibold">Redo Tasks</th>
                    <th className="px-2 py-2.5 text-center font-semibold">Refused Tasks</th>
                    <th className="px-2 py-2.5 text-center font-semibold">Repeated Reminders</th>
                    <th className="px-2 py-2.5 text-left font-semibold">Manager Notes</th>
                    <th className="px-2 py-2.5 text-left font-semibold">Saved</th>
                  </tr>
                </thead>
                <tbody>
                  {<TableLoadingBoundary loading={Boolean(rankingReviewsLoading && Object.keys(rankingReviews).length === 0)} colSpan={7} skeleton={<PageSkeleton name="manager reviews" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={5} rowHeight={40} columns={["Employee","Reviewer","Redo Tasks","Refused Tasks","Repeated Reminders","Manager Notes","Saved"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "14.29%" }))} /></PageSkeleton>}>{(
                    EMPLOYEE_RANKINGS.flatMap(employee => EMPLOYEE_RANKING_REVIEWERS.map((reviewer) => {
                      const key = rankingReviewKey(employee.name, reviewer);
                      const review = rankingReviews[key] || emptyRankingReview(rankingReviewDate, employee.name, reviewer);
                      const saving = rankingReviewSaving === key;
                      return (
                        <tr key={key} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
                          <td className="px-2 py-2 font-semibold text-dark-text">{employee.name}</td>
                          <td className="px-2 py-2">
                            <span className="rounded-md border border-indigo-500/20 bg-indigo-500/10 px-2 py-1 font-semibold text-indigo-200">{reviewer}</span>
                          </td>
                          {(['redo_tasks', 'refused_tasks', 'repeated_reminders'] as const).map(field => (
                            <td key={field} className="px-2 py-2 text-center">
                              <input
                                type="number"
                                min={0}
                                value={review[field] ?? 0}
                                onChange={(e) => setRankingReviewDraft(employee.name, reviewer, { [field]: Math.max(0, Number(e.target.value) || 0) })}
                                onBlur={() => saveRankingReview(employee.name, reviewer)}
                                className="h-9 w-20 rounded-lg border border-dark-border bg-dark-bg px-2 text-center font-semibold text-dark-text outline-none focus:border-indigo-500"
                              />
                            </td>
                          ))}
                          <td className="px-2 py-2">
                            <textarea
                              value={review.notes || ''}
                              onChange={(e) => setRankingReviewDraft(employee.name, reviewer, { notes: e.target.value })}
                              onBlur={() => saveRankingReview(employee.name, reviewer)}
                              rows={2}
                              placeholder="Weekly feedback..."
                              className="min-h-[52px] w-full resize-y rounded-lg border border-dark-border bg-dark-bg px-3 py-2 text-xs text-dark-text outline-none focus:border-indigo-500"
                            />
                          </td>
                          <td className="px-2 py-2 text-dark-text3">
                            {saving ? 'Saving...' : review.updated_at ? new Date(review.updated_at).toLocaleString() : 'Not saved'}
                          </td>
                        </tr>
                      );
                    }))
                  )}</TableLoadingBoundary>}
                </tbody>
              </table></ColorableTable>
            </div>
          </div>
        </div>
      )}

      {/* ============== HOURLY TAB ============== */}
      {subTab === 'hourly' && <HourlyDashboard isAdmin={isAdmin} canEditAll={canEditSheet} />}

      {/* ============== CONNECTIONS TAB ============== */}
      {subTab === 'connections' && (
        <div className="flex-1 min-h-0 overflow-auto custom-scrollbar pt-4">
          <div className="space-y-4">
            {/* Diagnostics banner */}
            <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
              <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
              <div>
                <h4 className="text-xs font-semibold text-indigo-400 font-sans tracking-wide">Connection Diagnostics</h4>
                <p className="text-[11px] text-dark-text3 mt-0.5">
                  This page pulls real-time data from the following third-party integrations and Google Sheets.
                </p>
              </div>
            </div>

            {/* Source cards */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                      <FileText size={15} className="text-emerald-400" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                      <p className="text-[9px] text-dark-text3">Responsibility Tracker Sheet</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  Pulls the TDO responsibility tracker directly from the master Google Sheet, including task owners, access requirements, frequency and the weekly completion checklist. The same spreadsheet also contains the "AI Team" and "Hourly" tabs that power their dashboard views.
                </p>
                <div className="mb-4">
                  <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                  <div className="flex flex-wrap gap-1.5">
                    {["Responsibility Tracking", "Daily Checklists", "Department SOPs", "AI Team", "Hourly Work Logs"].map(item => (
                      <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                    ))}
                  </div>
                </div>
                {sheetOpenUrl && (
                  <a href={sheetOpenUrl} target="_blank" rel="noreferrer" className="text-[10px] text-indigo-400 hover:text-indigo-300 underline font-semibold">
                    Open Source Sheet
                  </a>
                )}
              </div>

              {[
                { name: 'Weekly Numbers Sheet', id: '1z4HRe1U58Vfyq6D42c_8tBgqXuqzEmw5J9pv7DNHK9Y', desc: 'The master Customer-Service sheet. Powers the automatic rows for refunds, returns, out-of-stock, post-purchase, chargebacks and abandoned checkouts — each from its own tab, counted by date and person.', tags: ['Retail Refunds', 'Returns + Exchanges', 'Out of Stock', 'Post-Purchase', 'Chargebacks', 'Abandoned'] },
                { name: 'Happy / Unhappy Customers Sheet', id: '13fMIMxl1E8ZyNEtZhaoNegF6-vSTQasdGB34ix3hgY0', desc: 'Weekly happy and unhappy customer records. Connected by permanent sheet-ID so it keeps working even when the tabs are renamed each week.', tags: ['Happy Customers', 'Complaints'] },
                { name: 'Open Orders Delays Sheet', id: '1_SGKdUj5RazjgNpKL98rANq44xn5A2pFKZSlQtrFYR8', desc: 'Open-orders delay tracker. Powers the Delayed Orders automatic row, counted by order date.', tags: ['Delayed Orders'] },
                { name: 'Freshdesk Manager Log', id: '1ed4hPSt2KKPD4Y4-hnyZVk7OySDODewPuzriSsF5d5E', url: 'https://docs.google.com/spreadsheets/d/1ed4hPSt2KKPD4Y4-hnyZVk7OySDODewPuzriSsF5d5E/edit?gid=1679454849#gid=1679454849', desc: 'Provides the latest analysis runs for Customer Service insights. Powers the KPIs for common issues, repeat questions, and the issues & anomalies table.', tags: ['CS Insights', 'Common Issues', 'Repeat Questions', 'Issues & Anomalies'] },
              ].map((sheet, idx) => (
                <div key={sheet.id || idx} className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                        <FileText size={15} className="text-emerald-400" />
                      </div>
                      <div>
                        <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                        <p className="text-[9px] text-dark-text3">{sheet.name}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                      Connected
                    </div>
                  </div>
                  <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">{sheet.desc}</p>
                  <div className="mb-4">
                    <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                    <div className="flex flex-wrap gap-1.5">
                      {sheet.tags.map(item => (
                        <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                      ))}
                    </div>
                  </div>
                  <a href={(sheet as any).url || `https://docs.google.com/spreadsheets/d/${sheet.id}`} target="_blank" rel="noreferrer" className="text-[10px] text-indigo-400 hover:text-indigo-300 underline font-semibold">
                    Open Source Sheet
                  </a>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
