import ColorableTable from "../components/table/ColorableTable";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { useTeamWeekRange, useTeamWeekControls } from "../components/teamAutomationFilters";
import { useTeamSearch } from "../components/teamAutomationFilters";
import { OrdersToolbar as TeamToolbar, OrdersPageTitle as TeamPageTitle } from "../components/orders/OrdersToolbar";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import type { useAuth } from "../hooks/useAuth";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import WorkfolioAccessTab from "../components/workfolio/WorkfolioAccessTab";
import WorkfolioScreenshots from "../components/workfolio/WorkfolioScreenshots";
import WorkfolioScreenshotsTab from "../components/workfolio/WorkfolioScreenshotsTab";
import {
  RefreshCw, Search, X, ChevronRight, ChevronLeft, User, Calendar, Clock, BarChart2,
  CheckCircle2, AlertTriangle, ExternalLink, Activity, AppWindow, FileText, SlidersHorizontal,
  ArrowUpDown, ArrowUp, ArrowDown, ChevronDown, ChevronUp, Shield, Camera
} from "lucide-react";

interface Props {
  auth: ReturnType<typeof useAuth>;
}

interface HeaderDate {
  date: string;
  displayDate: string;
  dayName: string;
  fullDayName: string;
}

interface DailyRecord {
  date: string;
  displayDate: string;
  dayName: string;
  fullDayName: string;
  work: string;
  workMin: number;
  status: string;
  idle: string;
  idleMin: number;
  issue?: string;
}

interface AppEntry {
  app: string;
  dur: string;
  durMin: number;
  cls: string;
}

interface DayAppUsage {
  p: number;
  n: number;
  u: number;
  apps: AppEntry[];
}

interface EmployeeStats {
  totalWorkMin: number;
  totalWorkHoursStr: string;
  totalIdleMin: number;
  totalIdleHoursStr: string;
  daysWorked: number;
  score: number;
  pMin: number;
  nMin: number;
  uMin: number;
  pHoursStr: string;
  nHoursStr: string;
  uHoursStr: string;
}

interface EmployeeData {
  name: string;
  email?: string;
  days: DailyRecord[];
  appDays: Record<string, DayAppUsage>;
  weeklyApps: AppEntry[];
  stats: EmployeeStats;
  appsLoaded?: boolean;
}

interface ProductivityResponse {
  title: string;
  period: string;
  employee_count?: number;
  dates: HeaderDate[];
  employees: Record<string, EmployeeData>;
  source?: "api" | "sheet";
  fallback_reason?: string | null;
  // Backend values: "ok" | "sheet" | "deferred" | "empty" | "unavailable".
  apps_status?: string;
  apps_notice?: string | null;
  scope_notice?: string | null;
  requested_start?: string;
  requested_end?: string;
}

function isoDate(day: Date): string {
  const month = String(day.getMonth() + 1).padStart(2, "0");
  const date = String(day.getDate()).padStart(2, "0");
  return `${day.getFullYear()}-${month}-${date}`;
}

function weekCacheKey(start: string, end: string): string {
  return `workfolio-productivity:v3:${start}:${end}`;
}

function readWeekCache(start: string, end: string): ProductivityResponse | null {
  try {
    const raw = sessionStorage.getItem(weekCacheKey(start, end));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProductivityResponse;
    if (!parsed || typeof parsed !== "object" || !parsed.employees || !parsed.dates) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeWeekCache(start: string, end: string, payload: ProductivityResponse) {
  try {
    sessionStorage.setItem(weekCacheKey(start, end), JSON.stringify(payload));
  } catch {
    // The table still works when the browser refuses to store the snapshot.
  }
}

function currentWeek(): { start: string; end: string } {
  const now = new Date();
  const weekday = now.getDay();
  const monday = new Date(now);
  monday.setDate(now.getDate() - (weekday === 0 ? 6 : weekday - 1));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { start: isoDate(monday), end: isoDate(sunday) };
}

function shiftIso(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const next = new Date(year, month - 1, day);
  next.setDate(next.getDate() + days);
  return isoDate(next);
}

function mergeEmployeeApps(current: ProductivityResponse | null, email: string, apps: {
  appDays?: Record<string, DayAppUsage>;
  weeklyApps?: AppEntry[];
  apps_status?: string;
  apps_notice?: string | null;
}): ProductivityResponse | null {
  if (!current) return current;
  const target = email.toLowerCase();
  const employees: Record<string, EmployeeData> = {};
  for (const [key, employee] of Object.entries(current.employees)) {
    if ((employee.email || "").toLowerCase() !== target) {
      employees[key] = employee;
      continue;
    }
    const appDays = { ...(employee.appDays || {}) };
    for (const [day, group] of Object.entries(apps.appDays || {})) {
      const existing = appDays[day];
      appDays[day] = {
        p: existing?.p ?? group.p,
        n: existing?.n ?? group.n,
        u: existing?.u ?? group.u,
        apps: group.apps || [],
      };
    }
    employees[key] = {
      ...employee,
      appDays,
      weeklyApps: apps.weeklyApps || [],
      appsLoaded: true,
    };
  }
  const stillPending = Object.values(employees).some(employee => employee.email && !employee.appsLoaded);
  return {
    ...current,
    employees,
    apps_status: stillPending ? current.apps_status : "ok",
    apps_notice: apps.apps_status === "unavailable" ? (apps.apps_notice || current.apps_notice) : current.apps_notice,
  };
}

function formatMinutes(mins: number): string {
  if (!mins || mins <= 0) return "00h 00m";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h.toString().padStart(2, '0')}h ${m.toString().padStart(2, '0')}m`;
}

function getAvatarInitials(name: string): string {
  if (!name) return "U";
  const parts = name.trim().split(" ");
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function getStatusBadgeClass(status: string, workMin: number) {
  if (workMin <= 0 && status === "Unsure") {
    return "border-slate-200 bg-slate-50 text-slate-400 dark:border-dark-border dark:bg-dark-bg/60 dark:text-dark-text3";
  }
  const st = (status || "").toLowerCase();
  if (st.includes("productive")) {
    return "border-indigo-300/80 bg-indigo-50/90 text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-500/20 dark:text-indigo-200 font-semibold shadow-xs";
  }
  if (st.includes("unproductive")) {
    return "border-rose-300/80 bg-rose-50/90 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/20 dark:text-rose-200 font-semibold shadow-xs";
  }
  return "border-amber-300/80 bg-amber-50/90 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-200 font-semibold shadow-xs";
}

function getAppClassificationBadge(cls: string) {
  const c = (cls || "").toLowerCase();
  if (c.includes("productive") && !c.includes("unproductive")) {
    return <span className="shrink-0 px-2 py-0.5 rounded text-[10px] font-semibold border border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-500/30 dark:bg-indigo-500/20 dark:text-indigo-200">Productive</span>;
  }
  if (c.includes("unproductive")) {
    return <span className="shrink-0 px-2 py-0.5 rounded text-[10px] font-semibold border border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/20 dark:text-rose-200">Unproductive</span>;
  }
  return <span className="shrink-0 px-2 py-0.5 rounded text-[10px] font-semibold border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-200">Neutral</span>;
}

type WorkfolioTab = "productivity" | "screenshots" | "access";

/* Rail tone per tab, mirroring the Settings rail: the active pill wears its
 * hue, the rest stay neutral and only hint at it on hover. */
const WORKFOLIO_RAILS: { key: WorkfolioTab; label: string; subtitle: string; icon: React.ElementType; on: string; tile: string; hover: string }[] = [
  {
    key: "productivity", label: "Productivity", subtitle: "Tracking & Timesheets", icon: BarChart2,
    on: "border-indigo-500/35 bg-indigo-500/12 text-indigo-400",
    tile: "border-indigo-500/30 bg-indigo-500/15 text-indigo-400",
    hover: "hover:border-indigo-500/25 hover:text-indigo-400",
  },
  {
    key: "screenshots", label: "Screenshots", subtitle: "Captured work images", icon: Camera,
    on: "border-sky-500/35 bg-sky-500/12 text-sky-400",
    tile: "border-sky-500/30 bg-sky-500/15 text-sky-400",
    hover: "hover:border-sky-500/25 hover:text-sky-400",
  },
  {
    key: "access", label: "Access", subtitle: "Permissions & Control", icon: Shield,
    on: "border-emerald-500/35 bg-emerald-500/12 text-emerald-400",
    tile: "border-emerald-500/30 bg-emerald-500/15 text-emerald-400",
    hover: "hover:border-emerald-500/25 hover:text-emerald-400",
  },
];

export default function ProductivityPage({ auth }: Props) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "productivity");
  const tabOn = useCallback((name: string) => isDashboardTabOn(dashboards, "productivity", name), [dashboards]);
  const canFeature = useCallback((name: string) => {
    if (!canUseDashboardFeature(dashboard, `can_feature_productivity_${name}`, auth.user?.role, auth.sections?.productivity, dashboards)) return false;
    const visited = new Set<string>();
    let key: string | null | undefined = `can_feature_productivity_${name}`;
    while (key) {
      if (visited.has(key) || !tabOn(key.replace(/^can_feature_productivity_/, ""))) return false;
      visited.add(key);
      const feature = dashboard?.features?.find(item => item.key === key);
      if (!feature) return false;
      key = feature.parent_key;
    }
    return true;
  }, [dashboard, dashboards, auth.user?.role, auth.sections?.productivity, tabOn]);
  const featureAccessRef = useRef(canFeature);
  featureAccessRef.current = canFeature;
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const canNow = useCallback((name: string) => mountedRef.current && featureAccessRef.current(name), []);
  const [requestedMainTab, setMainTab] = useState<WorkfolioTab>("productivity");
  const allowedRails = WORKFOLIO_RAILS.filter(rail =>
    canFeature(rail.key) && (rail.key !== "screenshots" || auth.user?.role === "admin")
  );
  const mainTab = allowedRails.some(rail => rail.key === requestedMainTab) ? requestedMainTab : allowedRails[0]?.key;
  const inPanel = useWorkspaceSubtabs(allowedRails.map(({ key, label }) => ({ key, label })), mainTab, key => setMainTab(key as never));
  const canOverview = canFeature("overview");
  const canSheetInfo = canFeature("sheet_info");
  const canRead = canOverview || canSheetInfo;
  const canRefresh = canFeature("refresh");
  const readSource = useMemo(() => ({ canOverview, canSheetInfo }), [canOverview, canSheetInfo]);
  const readSourceRef = useRef(readSource);
  readSourceRef.current = readSource;
  useEffect(() => { if (mainTab && mainTab !== requestedMainTab) setMainTab(mainTab); }, [mainTab, requestedMainTab]);
  const [data, setData] = useState<ProductivityResponse | null>(null);
  const [range, setRange] = useTeamWeekRange();
  useTeamWeekControls(mainTab === "productivity" && canRead);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Search & Filter state
  const { search: searchTerm, setSearch: setSearchTerm, grouped } = useTeamSearch();
  const [sortMode, setSortMode] = useState<string>("score_desc");
  const [filterPill, setFilterPill] = useState<string>("all");
  const [requestedActiveTab, setActiveTab] = useState<"overview" | "connection">("overview");
  const activeTab = requestedActiveTab === "overview" && canOverview ? "overview" : requestedActiveTab === "connection" && canSheetInfo ? "connection" : canOverview ? "overview" : canSheetInfo ? "connection" : undefined;
  useEffect(() => { if (activeTab && activeTab !== requestedActiveTab) setActiveTab(activeTab); }, [activeTab, requestedActiveTab]);

  // Pagination State
  const [currentPage, setCurrentPage] = useState<number>(1);
  const ITEMS_PER_PAGE = 15;

  // Modal states
  const [selectedEmpForInfo, setSelectedEmpForInfo] = useState<string | null>(null);
  const [selectedEmpForDay, setSelectedEmpForDay] = useState<{ empName: string; date: string } | null>(null);
  const [selectedEmpForWeeklyApps, setSelectedEmpForWeeklyApps] = useState<string | null>(null);

  // Day Modal sub-filter for app classification
  const [dayAppFilter, setDayAppFilter] = useState<string>("all");
  const [weeklyAppFilter, setWeeklyAppFilter] = useState<string>("all");
  useEffect(() => {
    if (!canFeature("employee_info")) setSelectedEmpForInfo(null);
    if (!canFeature("day_breakdown")) { setSelectedEmpForDay(null); setDayAppFilter("all"); }
    if (!canFeature("weekly_apps")) { setSelectedEmpForWeeklyApps(null); setWeeklyAppFilter("all"); }
  }, [canFeature]);

  const pendingReadRef = useRef<{ force: boolean } | null>(null);
  const appsForceRef = useRef(false);
  const appsRunRef = useRef(0);
  const appsLoadingRef = useRef<Set<string>>(new Set());
  const [appsLoading, setAppsLoading] = useState<Record<string, boolean>>({});
  const dataRef = useRef<ProductivityResponse | null>(null);
  dataRef.current = data;

  const loadData = useCallback(async (forceRefresh = false) => {
    if (!(canNow("overview") || canNow("sheet_info")) || (forceRefresh && !canNow("refresh"))) return;
    const request = { force: forceRefresh };
    const source = readSourceRef.current;
    pendingReadRef.current = request;
    const isCurrent = () => pendingReadRef.current === request && readSourceRef.current === source &&
      (canNow("overview") || canNow("sheet_info")) && (!forceRefresh || canNow("refresh"));
    try {
      if (forceRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      appsForceRef.current = forceRefresh;

      const res = await api.workfolio.getProductivity(forceRefresh, range.start, range.end);
      if (isCurrent()) {
        setData(res);
        writeWeekCache(range.start, range.end, res);
      }
    } catch (e: any) {
      if (isCurrent()) setError(e?.detail || "Unable to load Workfolio productivity data.");
    } finally {
      if (isCurrent()) {
        pendingReadRef.current = null;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [canNow, range.start, range.end]);

  // App history is a separate, paged Workfolio call. The timesheet paints the
  // hours grid first; top-app labels then fill in for the visible page, and
  // the rest of the roster follows so paging still shows Top and View all.
  const loadEmployeeApps = useCallback(async (email: string) => {
    const target = email.trim().toLowerCase();
    if (!target || appsLoadingRef.current.has(target)) return;
    const snapshot = dataRef.current;
    if (!snapshot || snapshot.source !== "api") return;
    const employee = Object.values(snapshot.employees).find(
      item => (item.email || "").toLowerCase() === target,
    );
    if (!employee || employee.appsLoaded) return;
    appsLoadingRef.current.add(target);
    setAppsLoading(current => ({ ...current, [target]: true }));
    const start = snapshot.requested_start || range.start;
    const end = snapshot.requested_end || range.end;
    try {
      const apps = await api.workfolio.getApps(start, end, target, appsForceRef.current);
      if (!mountedRef.current) return;
      setData(current => mergeEmployeeApps(current, target, apps));
    } catch {
      if (!mountedRef.current) return;
      setData(current => mergeEmployeeApps(current, target, {
        appDays: {},
        weeklyApps: [],
        apps_status: "unavailable",
        apps_notice: "App and website history could not be loaded for this employee.",
      }));
    } finally {
      appsLoadingRef.current.delete(target);
      if (mountedRef.current) {
        setAppsLoading(current => {
          const next = { ...current };
          delete next[target];
          return next;
        });
      }
    }
  }, [range.start, range.end]);

  useEffect(() => {
    if (!canRead) { setData(null); setError(null); setLoading(false); setRefreshing(false); return; }
    // Paint the last timesheet for this week immediately. App history stays
    // out of this payload and is requested only when an employee popup opens.
    const cached = readWeekCache(range.start, range.end);
    if (cached) setData(cached);
    else setData(null);
    void loadData();
    return () => { pendingReadRef.current = null; };
  }, [loadData, canRead, canOverview, canSheetInfo, range.start, range.end]);
  useEffect(() => {
    if (!canRefresh && pendingReadRef.current?.force) {
      pendingReadRef.current = null;
      setLoading(false);
      setRefreshing(false);
    }
  }, [canRefresh]);

  // Reset to page 1 on filter/search change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, sortMode, filterPill]);

  // List of employees array
  const employeesList = useMemo<EmployeeData[]>(() => {
    if (!data || !data.employees) return [];
    return Object.values(data.employees);
  }, [data]);

  const headerDates = useMemo<HeaderDate[]>(() => {
    return data?.dates || [];
  }, [data]);

  // Dynamic KPI Summary calculations
  const summaryKpis = useMemo(() => {
    let totalWorkMin = 0;
    let totalIdleMin = 0;
    let totalPMin = 0;
    let totalNMin = 0;
    let totalUMin = 0;
    let productiveDaysCount = 0;
    let totalDaySlots = 0;

    employeesList.forEach((emp) => {
      totalWorkMin += emp.stats.totalWorkMin;
      totalIdleMin += emp.stats.totalIdleMin;
      totalPMin += emp.stats.pMin;
      totalNMin += emp.stats.nMin;
      totalUMin += emp.stats.uMin;

      emp.days.forEach((d) => {
        totalDaySlots += 1;
        if (d.status === "Productive" || d.workMin > 0) {
          productiveDaysCount += 1;
        }
      });
    });

    const workersCount = employeesList.length;
    const daysCount = headerDates.length || 7;

    const formattedWorkTime = formatMinutes(totalWorkMin);
    const formattedIdleTime = formatMinutes(totalIdleMin);
    const formattedPAppTime = formatMinutes(totalPMin);
    const formattedUAppTime = formatMinutes(totalUMin);

    const idlePct = totalWorkMin > 0 ? ((totalIdleMin / totalWorkMin) * 100).toFixed(1) : "0.0";

    const totalTrackedAppMin = totalPMin + totalNMin + totalUMin;
    const pAppPct = totalTrackedAppMin > 0 ? Math.round((totalPMin / totalTrackedAppMin) * 100) : 0;

    return {
      totalWorkTimeStr: formattedWorkTime,
      workersSub: `${workersCount} workers · ${daysCount} days`,
      totalIdleTimeStr: formattedIdleTime,
      idleSub: `${idlePct}% of worked time`,
      pAppTimeStr: formattedPAppTime,
      pAppSub: `${pAppPct}% of tracked app time`,
      uAppTimeStr: formattedUAppTime,
      uAppSub: `${formattedUAppTime} to recover`,
      productiveDayMarks: `${productiveDaysCount} / ${totalDaySlots}`,
      productiveDaysPct: totalDaySlots > 0 ? `${Math.round((productiveDaysCount / totalDaySlots) * 100)}% active days` : "0% active days"
    };
  }, [employeesList, headerDates]);

  // Filtered & Sorted employees
  const filteredEmployees = useMemo(() => {
    let list = [...employeesList];

    // Search filter
    const term = searchTerm.trim().toLowerCase();
    if (term) {
      list = list.filter((e) => e.name.toLowerCase().includes(term));
    }

    // Status / Category Filter
    if (filterPill === "high") {
      list = list.filter((e) => e.stats.score >= 80);
    } else if (filterPill === "low") {
      list = list.filter((e) => e.stats.score < 80);
    } else if (filterPill === "worked_5d") {
      list = list.filter((e) => e.stats.daysWorked >= 5);
    }

    // Sort mode
    switch (sortMode) {
      case "score_desc":
        list.sort((a, b) => b.stats.score - a.stats.score);
        break;
      case "score_asc":
        list.sort((a, b) => a.stats.score - b.stats.score);
        break;
      case "work_desc":
        list.sort((a, b) => b.stats.totalWorkMin - a.stats.totalWorkMin);
        break;
      case "work_asc":
        list.sort((a, b) => a.stats.totalWorkMin - b.stats.totalWorkMin);
        break;
      case "idle_desc":
        list.sort((a, b) => b.stats.totalIdleMin - a.stats.totalIdleMin);
        break;
      case "idle_asc":
        list.sort((a, b) => a.stats.totalIdleMin - b.stats.totalIdleMin);
        break;
      case "apps_count_desc":
        list.sort((a, b) => (b.weeklyApps?.length || 0) - (a.weeklyApps?.length || 0));
        break;
      case "apps_dur_desc":
        list.sort((a, b) => (b.stats.pMin + b.stats.nMin + b.stats.uMin) - (a.stats.pMin + a.stats.nMin + a.stats.uMin));
        break;
      case "p_hours_desc":
        list.sort((a, b) => b.stats.pMin - a.stats.pMin);
        break;
      case "name_asc":
        list.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case "name_desc":
        list.sort((a, b) => b.name.localeCompare(a.name));
        break;
      default:
        break;
    }

    return list;
  }, [employeesList, searchTerm, sortMode, filterPill]);

  // Pagination calculation
  const totalPages = useMemo(() => {
    return Math.ceil(filteredEmployees.length / ITEMS_PER_PAGE) || 1;
  }, [filteredEmployees]);

  const paginatedEmployees = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredEmployees.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredEmployees, currentPage]);

  useEffect(() => {
    if (!data || data.source !== "api") return;
    const name = selectedEmpForInfo || selectedEmpForWeeklyApps || selectedEmpForDay?.empName;
    if (!name) return;
    const employee = data.employees[name];
    if (employee?.email && !employee.appsLoaded) void loadEmployeeApps(employee.email);
  }, [data, selectedEmpForInfo, selectedEmpForWeeklyApps, selectedEmpForDay, loadEmployeeApps]);

  const visibleAppEmails = useMemo(
    () => paginatedEmployees.map(employee => (employee.email || "").trim().toLowerCase()).filter(Boolean).join("|"),
    [paginatedEmployees],
  );

  useEffect(() => {
    const snapshot = dataRef.current;
    if (mainTab !== "productivity" || !snapshot || snapshot.source !== "api" || snapshot.apps_status === "ok" || snapshot.apps_status === "sheet") return;
    const run = ++appsRunRef.current;
    const visible = new Set(visibleAppEmails.split("|").filter(Boolean));
    const pending = [...new Set(
      Object.values(snapshot.employees)
        .filter(employee => employee.email && !employee.appsLoaded)
        .map(employee => employee.email!.trim().toLowerCase()),
    )];
    pending.sort((left, right) => Number(visible.has(right)) - Number(visible.has(left)));
    let cursor = 0;
    const worker = async () => {
      while (appsRunRef.current === run) {
        const email = pending[cursor++];
        if (!email) return;
        await loadEmployeeApps(email);
      }
    };
    void Promise.all([worker(), worker(), worker()]);
    return () => { appsRunRef.current += 1; };
  }, [mainTab, data?.source, data?.apps_status, data?.requested_start, data?.requested_end, visibleAppEmails, loadEmployeeApps]);

  // Header column click handlers for sorting
  const handleToggleWorkSort = () => {
    if (sortMode === "work_desc") {
      setSortMode("work_asc");
    } else {
      setSortMode("work_desc");
    }
  };

  const handleToggleAppsSort = () => {
    if (sortMode === "apps_dur_desc") {
      setSortMode("apps_count_desc");
    } else {
      setSortMode("apps_dur_desc");
    }
  };

  const handleToggleNameSort = () => {
    if (sortMode === "name_asc") {
      setSortMode("name_desc");
    } else {
      setSortMode("name_asc");
    }
  };

  // Modal target objects
  const empInfoTarget = useMemo(() => {
    if (!selectedEmpForInfo || !data?.employees) return null;
    return data.employees[selectedEmpForInfo] || null;
  }, [selectedEmpForInfo, data]);

  const empInfoDistinctProductiveApps = useMemo(() => {
    if (!empInfoTarget) return 0;
    return (empInfoTarget.weeklyApps || []).filter(
      (a) => a.cls.toLowerCase().includes("productive") && !a.cls.toLowerCase().includes("unproductive")
    ).length;
  }, [empInfoTarget]);

  const empInfoDistinctUnproductiveApps = useMemo(() => {
    if (!empInfoTarget) return 0;
    return (empInfoTarget.weeklyApps || []).filter(
      (a) => a.cls.toLowerCase().includes("unproductive")
    ).length;
  }, [empInfoTarget]);

  const empDayTarget = useMemo(() => {
    if (!selectedEmpForDay || !data?.employees) return null;
    const emp = data.employees[selectedEmpForDay.empName];
    if (!emp) return null;
    const dayRecord = emp.days.find(d => d.date === selectedEmpForDay.date);
    const dayApps = emp.appDays?.[selectedEmpForDay.date] || { p: 0, n: 0, u: 0, apps: [] };
    return { emp, dayRecord, dayApps, date: selectedEmpForDay.date };
  }, [selectedEmpForDay, data]);

  const empWeeklyAppsTarget = useMemo(() => {
    if (!selectedEmpForWeeklyApps || !data?.employees) return null;
    return data.employees[selectedEmpForWeeklyApps] || null;
  }, [selectedEmpForWeeklyApps, data]);

  const dataStatus = (error ? (
      <div className="h-full flex items-center justify-center p-8 select-none">
        <div className="text-center space-y-4 max-w-md bg-dark-bg2 border border-dark-border p-6 rounded-2xl shadow-xl">
          <AlertTriangle className="w-10 h-10 text-rose-400 mx-auto" />
          <p className="text-xs text-rose-300 font-medium">{error}</p>
          <button
            disabled={!canRefresh || !canRead}
            onClick={() => loadData(true)}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold shadow-md transition-all flex items-center gap-2 mx-auto"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry Connection
          </button>
        </div>
      </div>
    ) : null);

  return (
    <PageLoadingBoundary skeletonKey="productivity" name="Productivity" loading={canRead && mainTab === "productivity" && loading && !data} error={!!error && !data} scope="page" tab={mainTab === "access" ? "access" : activeTab}>
<div className="h-full overflow-y-auto px-6 py-6 pb-20 select-none space-y-5 bg-dark-bg">
      {/* Tab rail. The page title was removed on request — the rail names the
          view, so a heading above it only repeated the active tab. The period
          and roster count that lived in the title move onto this row as pills
          so no information is lost with it. */}
      <header className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          {!inPanel && allowedRails.map(t => {
            const on = mainTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => { if (canNow(t.key)) setMainTab(t.key); }}
                aria-current={on ? "page" : undefined}
                className={`flex shrink-0 items-center gap-2.5 rounded-xl border px-3 py-2 transition-colors duration-200 ${
                  on ? t.on : `border-dark-border bg-dark-bg2/40 text-dark-text3 ${t.hover}`
                }`}
              >
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                  on ? t.tile : "border-dark-border bg-dark-bg3/50 text-dark-text3"
                }`}>
                  <t.icon className="w-3.5 h-3.5" />
                </span>
                <span className="text-left">
                  <span className={`block text-[12px] font-bold leading-tight ${on ? "" : "text-dark-text2"}`}>{t.label}</span>
                  <span className="mt-0.5 block text-[10px] font-normal leading-normal text-dark-text3">{t.subtitle}</span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Action Controls — productivity view only. */}
        <TeamToolbar><div className={`order-2 flex flex-wrap items-center justify-end gap-2 ${mainTab === "productivity" ? "" : "hidden"}`}>
          {canRead && !grouped && <span className="hidden items-center gap-2 sm:flex">
            <button
              type="button"
              onClick={() => setRange((current) => ({ start: shiftIso(current.start, -7), end: shiftIso(current.end, -7) }))}
              className="rounded-md border border-dark-border bg-dark-bg2 p-1 text-dark-text2 hover:bg-dark-bg3"
              title="Previous week"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/25 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.09em] text-indigo-400">
              <Calendar className="w-3 h-3" />
              {data?.period || "AUG 10–16, 2026"}
            </span>
            <button
              type="button"
              onClick={() => setRange((current) => ({ start: shiftIso(current.start, 7), end: shiftIso(current.end, 7) }))}
              className="rounded-md border border-dark-border bg-dark-bg2 p-1 text-dark-text2 hover:bg-dark-bg3"
              title="Next week"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setRange(currentWeek())}
              className="rounded-md border border-dark-border bg-dark-bg2 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.09em] text-dark-text2 hover:bg-dark-bg3"
            >
              This week
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-md border border-dark-border2 bg-dark-bg3/60 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.09em] text-dark-text2">
              <User className="w-3 h-3" />
              {canOverview ? filteredEmployees.length : (data?.employee_count ?? 0)} employees
            </span>
          </span>}
          <button
            type="button"
            disabled={activeTab === "overview" ? !canSheetInfo : !canOverview}
            onClick={() => {
              const next = activeTab === "overview" ? "connection" : "overview";
              if (canNow(next === "overview" ? "overview" : "sheet_info")) setActiveTab(next);
            }}
            className="px-3.5 py-1.5 rounded-xl border border-dark-border bg-dark-bg2 hover:bg-dark-bg3 text-xs font-medium text-dark-text2 transition-all flex items-center gap-2"
          >
            <FileText className="w-3.5 h-3.5 text-indigo-400" />
            {activeTab === "overview" ? "Sheet Info" : "Back to Table"}
          </button>

          <button aria-busy={Boolean(refreshing)}
            type="button"
            disabled={refreshing || !canRefresh || !canRead}
            onClick={() => loadData(true)}
            className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-all flex items-center gap-2 shadow-sm disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            {refreshing ? "Syncing..." : "Sync Sheet"}
          </button>
        </div></TeamToolbar>
      </header>
      {!mainTab && <div className="rounded-xl border border-dark-border p-6 text-xs text-dark-text3">No Workfolio tabs are available for your account.</div>}

      {/* ── PRODUCTIVITY TAB ──────────────────────────────────────
          Untouched: this is exactly the view the page rendered before the
          rail was added, now gated behind its own tab. */}
      {mainTab === "productivity" && (<>

      {data && (data.fallback_reason || data.apps_notice || data.scope_notice) && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-100">
          {[data.fallback_reason, data.apps_notice, data.scope_notice].filter(Boolean).join(" ")}
        </div>
      )}

      {/* Tab: Sheet Info View */}
      {!activeTab ? <div className="rounded-xl border border-dark-border p-6 text-xs text-dark-text3">No Productivity views are available for your account.</div> : dataStatus ? dataStatus : activeTab === "connection" ? (
        <div className="bg-dark-bg2 border border-dark-border rounded-2xl p-6 space-y-4 max-w-3xl">
          <h2 className="text-xs font-semibold text-dark-text flex items-center gap-2">
            <FileText className="w-4 h-4 text-indigo-400" />
            {data?.source === "api" ? "Workfolio API Connection" : "Connected Google Sheet Details"}
          </h2>
          <p className="text-xs text-dark-text3 leading-relaxed">
            {data?.source === "api"
              ? "This dashboard reads timesheets, daily activity, and app usage from the Workfolio API. The API token stays on the server."
              : "This dashboard is using the Google Sheet fallback because live Workfolio API data is unavailable."}
          </p>
          <div className="p-4 rounded-xl bg-dark-bg border border-dark-border space-y-2 text-xs font-mono">
            <div className="flex justify-between">
              <span className="text-dark-text3">Sheet Title:</span>
              <span className="text-dark-text font-semibold">{data?.title}</span>
            </div>
            {data?.source !== "api" && (
            <div className="flex justify-between">
              <span className="text-dark-text3">Target URL:</span>
              <a
                href="https://docs.google.com/spreadsheets/d/1L3RcoovDrMLd2spnV-DFQM3OXOwTVjk3NyQSuuRGTwM/edit?gid=0#gid=0"
                target="_blank"
                rel="noreferrer"
                className="text-indigo-400 hover:underline flex items-center gap-1"
              >
                Open Google Sheet <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            )}
            <div className="flex justify-between gap-4">
              <span className="text-dark-text3">Source:</span>
              <span className="text-indigo-400 text-right">{data?.source === "api" ? "Workfolio API" : "Google Sheet fallback"}</span>
            </div>
            {data?.source !== "api" && (
            <div className="flex justify-between">
              <span className="text-dark-text3">Read Range:</span>
              <span className="text-indigo-400">Daily Productivity!A:F & Apps & Sites Usage!A:E</span>
            </div>
            )}
          </div>
        </div>
      ) : (
        /* Tab: Overview Main Table View */
        <PC.Provider panelKey="productivity.main" user={auth.user} baseVisibility>
        <div className="space-y-4">
          {/* Workfolio filters stay inside this tab, above its summary cards. */}
          <div className={grouped ? "flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-dark-border pb-3" : "flex items-center justify-between flex-wrap gap-3 p-3.5 bg-dark-bg2 border border-dark-border rounded-2xl shadow-lg"}>
            {/* Left: Search input */}
            {!grouped && <div className="relative min-w-[240px] max-w-xs flex-1">
              <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-dark-text3" />
              <input
                type="text"
                placeholder="Search employee name..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-dark-bg border border-dark-border rounded-xl text-dark-text placeholder-dark-text3 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30 transition-all"
              />
              {searchTerm && (
                <button
                  onClick={() => setSearchTerm("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-dark-text3 hover:text-dark-text"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>}

            {/* Filter Pills */}
            <div className={grouped ? "flex min-w-0 flex-wrap items-center gap-1.5 text-xs" : "flex items-center gap-1.5 overflow-x-auto text-xs"}>
              <button
                onClick={() => setFilterPill("all")}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold transition-all border ${
                  filterPill === "all"
                    ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-200 shadow-xs"
                    : "border-dark-border bg-dark-bg/60 text-dark-text3 hover:text-dark-text2"
                }`}
              >
                All Team ({employeesList.length})
              </button>
              <button
                onClick={() => setFilterPill("high")}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold transition-all border ${
                  filterPill === "high"
                    ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-200 shadow-xs"
                    : "border-dark-border bg-dark-bg/60 text-dark-text3 hover:text-dark-text2"
                }`}
              >
                High Productivity (80%+)
              </button>
              <button
                onClick={() => setFilterPill("low")}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold transition-all border ${
                  filterPill === "low"
                    ? "border-amber-500/40 bg-amber-500/20 text-amber-200 shadow-xs"
                    : "border-dark-border bg-dark-bg/60 text-dark-text3 hover:text-dark-text2"
                }`}
              >
                Low / Unsure
              </button>
              <button
                onClick={() => setFilterPill("worked_5d")}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold transition-all border ${
                  filterPill === "worked_5d"
                    ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-200 shadow-xs"
                    : "border-dark-border bg-dark-bg/60 text-dark-text3 hover:text-dark-text2"
                }`}
              >
                Worked 5+ Days
              </button>
            </div>

            {/* Column controls and sorting stay alongside the productivity filters. */}
            <div className="tdo-filter-bar flex min-w-0 flex-wrap items-center justify-end gap-2">
              <PC.Toolbar />
              <div className="relative flex items-center">
                <SlidersHorizontal className="w-3.5 h-3.5 absolute left-3 text-indigo-400 pointer-events-none z-10" />
                <select
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value)}
                  className="bg-dark-bg border border-dark-border hover:border-indigo-500/40 focus:border-indigo-500 text-dark-text text-xs rounded-xl pl-8 pr-7 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 transition-all font-medium appearance-none cursor-pointer"
                >
                  <optgroup label="⏱ Total Hours Given">
                    <option value="work_desc">Total Hours: Max → Min</option>
                    <option value="work_asc">Total Hours: Min → Max</option>
                  </optgroup>
                  <optgroup label="🌐 Apps & Sites Usage">
                    <option value="apps_dur_desc">App Duration: Longest → Shortest</option>
                    <option value="apps_count_desc">Apps & Sites Count: Most → Fewest</option>
                    <option value="p_hours_desc">Productive Hours: Max → Min</option>
                  </optgroup>
                  <optgroup label="📊 Productivity Rating">
                    <option value="score_desc">Productivity Score: High → Low</option>
                    <option value="score_asc">Productivity Score: Low → High</option>
                    <option value="idle_desc">Idle Time: Max → Min</option>
                    <option value="idle_asc">Idle Time: Min → Max</option>
                  </optgroup>
                  <optgroup label="👤 Employee Name">
                    <option value="name_asc">Name: A → Z</option>
                    <option value="name_desc">Name: Z → A</option>
                  </optgroup>
                </select>
                <ChevronDown className="w-3.5 h-3.5 absolute right-2.5 text-dark-text3 pointer-events-none z-10" />
              </div>
            </div>
          </div>

          {/* 5 KPI Summary Cards Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3.5">
            {/* Card 1: Total Hours Worked */}
            <div className="bg-dark-bg2 border border-dark-border rounded-2xl p-4 shadow-lg hover:border-indigo-500/30 transition-all space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase font-bold text-dark-text3 tracking-wider">Total hours worked</span>
                <div className="w-7 h-7 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
                  <Clock className="w-3.5 h-3.5" />
                </div>
              </div>
              <div className="text-xl font-bold font-mono text-dark-text tracking-tight mt-1">
                {summaryKpis.totalWorkTimeStr}
              </div>
              <div className="text-[11px] text-indigo-300/90 font-mono font-medium">
                {summaryKpis.workersSub}
              </div>
            </div>

            {/* Card 2: Total Idle Time */}
            <div className="bg-dark-bg2 border border-dark-border rounded-2xl p-4 shadow-lg hover:border-amber-500/30 transition-all space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase font-bold text-dark-text3 tracking-wider">Total idle time</span>
                <div className="w-7 h-7 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
                  <Activity className="w-3.5 h-3.5" />
                </div>
              </div>
              <div className="text-xl font-bold font-mono text-dark-text tracking-tight mt-1">
                {summaryKpis.totalIdleTimeStr}
              </div>
              <div className="text-[11px] text-amber-300/90 font-mono font-medium">
                {summaryKpis.idleSub}
              </div>
            </div>

            {/* Card 3: Productive App Time */}
            <div className="bg-dark-bg2 border border-dark-border rounded-2xl p-4 shadow-lg hover:border-indigo-500/30 transition-all space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase font-bold text-dark-text3 tracking-wider">Productive app time</span>
                <div className="w-7 h-7 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                </div>
              </div>
              <div className="text-xl font-bold font-mono text-dark-text tracking-tight mt-1">
                {summaryKpis.pAppTimeStr}
              </div>
              <div className="text-[11px] text-indigo-300/90 font-mono font-medium">
                {summaryKpis.pAppSub}
              </div>
            </div>

            {/* Card 4: Unproductive App Time */}
            <div className="bg-dark-bg2 border border-dark-border rounded-2xl p-4 shadow-lg hover:border-rose-500/30 transition-all space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase font-bold text-dark-text3 tracking-wider">Unproductive app time</span>
                <div className="w-7 h-7 rounded-lg bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                </div>
              </div>
              <div className="text-xl font-bold font-mono text-dark-text tracking-tight mt-1">
                {summaryKpis.uAppTimeStr}
              </div>
              <div className="text-[11px] text-rose-300/90 font-mono font-medium">
                {summaryKpis.uAppSub}
              </div>
            </div>

            {/* Card 5: Productive Day-Marks */}
            <div className="bg-dark-bg2 border border-dark-border rounded-2xl p-4 shadow-lg hover:border-indigo-500/30 transition-all space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase font-bold text-dark-text3 tracking-wider">Productive day-marks</span>
                <div className="w-7 h-7 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
                  <Calendar className="w-3.5 h-3.5" />
                </div>
              </div>
              <div className="text-xl font-bold font-mono text-dark-text tracking-tight mt-1">
                {summaryKpis.productiveDayMarks}
              </div>
              <div className="text-[11px] text-indigo-300/90 font-mono font-medium">
                {summaryKpis.productiveDaysPct}
              </div>
            </div>
          </div>




          {/* Main Table Container styled matching ProductsPage */}
          <div className="rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl overflow-hidden flex flex-col">
            <div className="overflow-x-auto">
              <ColorableTable id="ProductivityPage-1"><table className="w-full text-left border-collapse min-w-[1100px]">
                <thead className="sticky top-0 z-20 bg-dark-bg2 backdrop-blur border-b border-dark-border [&>tr>th]:align-top text-[10px] font-semibold uppercase tracking-wider text-dark-text3">
                  <tr>
                    <PC.Headers>
                    {/* Interactive Header: Employee */}
                    <th className="py-2.5 px-2 w-60">
                      <button
                        onClick={handleToggleNameSort}
                        className="flex items-center gap-1.5 hover:text-indigo-300 transition-colors uppercase font-semibold"
                        title="Click to toggle name sorting A-Z"
                      >
                        <span>Employee</span>
                        {sortMode === "name_asc" && <ArrowUp className="w-3 h-3 text-indigo-400" />}
                        {sortMode === "name_desc" && <ArrowDown className="w-3 h-3 text-indigo-400" />}
                        {sortMode !== "name_asc" && sortMode !== "name_desc" && <ArrowUpDown className="w-3 h-3 opacity-40" />}
                      </button>
                    </th>

                    {/* Interactive Header: Total Hours (Max & Min Sort) */}
                    <th className="py-2.5 px-2 w-36">
                      <button
                        onClick={handleToggleWorkSort}
                        className="flex items-center gap-1.5 hover:text-indigo-300 transition-colors uppercase font-semibold"
                        title="Click to toggle Max and Min Total Hours given by employee"
                      >
                        <span>Total Hours</span>
                        {sortMode === "work_desc" && <ArrowDown className="w-3 h-3 text-indigo-400 font-bold" />}
                        {sortMode === "work_asc" && <ArrowUp className="w-3 h-3 text-indigo-400 font-bold" />}
                        {sortMode !== "work_desc" && sortMode !== "work_asc" && <ArrowUpDown className="w-3 h-3 opacity-40" />}
                      </button>
                    </th>

                    {/* Dynamic Days & Dates Header Columns */}
                    {headerDates.map((hd) => (
                      <th key={hd.date} className="py-2.5 px-2 text-center min-w-[118px]">
                        <div className="text-dark-text font-bold text-xs uppercase">{hd.dayName}</div>
                        <div className="text-[10px] text-dark-text3 font-mono uppercase">{hd.displayDate}</div>
                      </th>
                    ))}

                    {/* Interactive Header: Apps & Sites Usage (Most Used Sort) */}
                    <th className="py-2.5 px-2 min-w-[240px]">
                      <button
                        onClick={handleToggleAppsSort}
                        className="flex items-center gap-1.5 hover:text-indigo-300 transition-colors uppercase font-semibold"
                        title="Click to toggle sorting for most used apps & sites"
                      >
                        <span>Apps & Sites Usage (Week)</span>
                        {(sortMode === "apps_dur_desc" || sortMode === "apps_count_desc") && (
                          <ArrowDown className="w-3 h-3 text-indigo-400 font-bold" />
                        )}
                        {sortMode !== "apps_dur_desc" && sortMode !== "apps_count_desc" && (
                          <ArrowUpDown className="w-3 h-3 opacity-40" />
                        )}
                      </button>
                    </th>
                    </PC.Headers>
                  </tr>
                </thead>

                <tbody className="divide-y divide-dark-border/50 text-xs">
                  {paginatedEmployees.length === 0 ? (
                    <tr>
                      <PC.Span>
                      <td colSpan={3 + headerDates.length} className="py-12 text-center text-dark-text3">
                        No employees match the selected search & filter criteria.
                      </td>
                      </PC.Span>
                    </tr>
                  ) : (
                    paginatedEmployees.map((emp) => {
                      return (
                        <tr
                          key={emp.name}
                          className="hover:bg-dark-bg3/50 transition-colors group h-10"
                        >
                          <PC.Cells rowId={emp.name}>
                          {/* Col 1: Employee Info (Click to open User Info Modal) */}
                          <td className="py-2 px-2">
                            <button
                              disabled={!canFeature("employee_info")}
                              onClick={() => { if (canNow("employee_info")) setSelectedEmpForInfo(emp.name); }}
                              className="flex items-center gap-3 text-left w-full group/user hover:opacity-90 transition-all"
                              title="Click to view full user information"
                            >
                              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-600/30 to-purple-600/30 border border-indigo-500/30 flex items-center justify-center text-xs font-bold text-indigo-200 shrink-0 shadow-sm group-hover/user:scale-105 transition-transform">
                                {getAvatarInitials(emp.name)}
                              </div>
                              <div className="truncate">
                                <div className="font-semibold text-dark-text group-hover/user:text-indigo-300 transition-colors truncate flex items-center gap-1.5">
                                  {emp.name}
                                </div>
                                <div className="text-[10px] text-dark-text3 flex items-center gap-1 mt-0.5">
                                  <span>{emp.stats.daysWorked} days worked</span>
                                  <span>•</span>
                                  <span className="text-indigo-400 font-semibold">{emp.stats.score}% score</span>
                                </div>
                              </div>
                            </button>
                          </td>

                          {/* Col 2: Total Hours Pill */}
                          <td className="py-2 px-2">
                            <div className="space-y-1">
                              <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-indigo-200 text-xs font-bold font-mono">
                                {emp.stats.totalWorkHoursStr}
                              </div>
                              <div className="text-[10px] text-dark-text3 font-mono pl-0.5">
                                Idle: {emp.stats.totalIdleHoursStr}
                              </div>
                            </div>
                          </td>

                          {/* Col 3: Day Columns (Click cell to open Day Breakdown Modal) */}
                          {headerDates.map((hd) => {
                            const dayRec = emp.days.find((d) => d.date === hd.date);
                            const workMin = dayRec ? dayRec.workMin : 0;
                            const workStr = dayRec ? dayRec.work : "00h 00m";
                            const status = dayRec ? dayRec.status : "Unsure";
                            const isWorked = workMin > 0 || status === "Productive";

                            return (
                              <td key={hd.date} className="py-2 px-2 text-center align-middle">
                                <button
                                  disabled={!canFeature("day_breakdown")}
                                  onClick={() => { if (canNow("day_breakdown")) setSelectedEmpForDay({ empName: emp.name, date: hd.date }); }}
                                  className={`w-full py-2 px-2.5 rounded-xl text-center transition-all border flex flex-col items-center justify-center gap-0.5 ${
                                    isWorked
                                      ? getStatusBadgeClass(status, workMin)
                                      : "border-dark-border/40 bg-dark-bg/30 text-dark-text3/50 hover:bg-dark-bg3/60 hover:text-dark-text3"
                                  }`}
                                  title={`Click to view day detail for ${hd.fullDayName} (${hd.displayDate})`}
                                >
                                  <span className="font-mono text-[11px] font-bold">
                                    {isWorked ? workStr : "—"}
                                  </span>
                                  {isWorked && (
                                    <span className="text-[9px] font-mono text-dark-text3 font-medium opacity-80">
                                      Idle: {dayRec?.idle || "00h 00m 00s"}
                                    </span>
                                  )}
                                </button>
                              </td>
                            );
                          })}

                          {/* Col 4: Apps & Sites Summary (Click to open Weekly Apps Modal) */}
                          <td className="py-2 px-2">
                            <button
                              disabled={!canFeature("weekly_apps")}
                              onClick={() => { if (canNow("weekly_apps")) setSelectedEmpForWeeklyApps(emp.name); }}
                              className="w-full text-left p-2 rounded-xl border border-dark-border/50 bg-dark-bg/60 hover:bg-dark-bg3/60 hover:border-indigo-500/30 transition-all space-y-1.5 group/apps"
                              title="Click to view all apps used this week"
                            >
                              {/* Stacked Progress bar */}
                              <div className="h-2 w-full rounded-full bg-dark-bg overflow-hidden flex">
                                {emp.stats.pMin > 0 && (
                                  <div
                                    style={{ width: `${(emp.stats.pMin / (emp.stats.pMin + emp.stats.nMin + emp.stats.uMin || 1)) * 100}%` }}
                                    className="bg-indigo-600 h-full"
                                    title={`Productive: ${emp.stats.pHoursStr}`}
                                  />
                                )}
                                {emp.stats.nMin > 0 && (
                                  <div
                                    style={{ width: `${(emp.stats.nMin / (emp.stats.pMin + emp.stats.nMin + emp.stats.uMin || 1)) * 100}%` }}
                                    className="bg-amber-500 h-full"
                                    title={`Neutral: ${emp.stats.nHoursStr}`}
                                  />
                                )}
                                {emp.stats.uMin > 0 && (
                                  <div
                                    style={{ width: `${(emp.stats.uMin / (emp.stats.pMin + emp.stats.nMin + emp.stats.uMin || 1)) * 100}%` }}
                                    className="bg-rose-500 h-full"
                                    title={`Unproductive: ${emp.stats.uHoursStr}`}
                                  />
                                )}
                              </div>

                              {/* App summary badges */}
                              <div className="flex items-center justify-between text-[10px]">
                                <div className="truncate text-dark-text2 font-medium flex items-center gap-1">
                                  {!emp.appsLoaded && data?.source === "api" ? (
                                    <span className="text-dark-text3 italic">
                                      {appsLoading[(emp.email || "").toLowerCase()] ? "Loading apps…" : "View apps"}
                                    </span>
                                  ) : emp.weeklyApps.length > 0 ? (
                                    <span className="truncate group-hover/apps:text-indigo-300">
                                      Top: <span className="font-semibold text-dark-text">{emp.weeklyApps[0].app}</span> ({emp.weeklyApps[0].dur})
                                    </span>
                                  ) : (
                                    <span className="text-dark-text3 italic">No app logs</span>
                                  )}
                                </div>
                                <span className="text-indigo-400 font-semibold group-hover/apps:underline text-[9px] shrink-0 ml-1">
                                  {emp.appsLoaded || data?.source !== "api" ? `View all (${emp.weeklyApps.length})` : "View all"}
                                </span>
                              </div>
                            </button>
                          </td>
                          </PC.Cells>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table></ColorableTable>
            </div>

            {/* Pagination Footer (Max 15 per page) */}
            <div className="flex items-center justify-between px-4 py-3 border-t border-dark-border bg-dark-bg/80 flex-wrap gap-3">
              <div className="text-xs text-dark-text3">
                Showing <span className="font-semibold text-dark-text">{filteredEmployees.length === 0 ? 0 : (currentPage - 1) * ITEMS_PER_PAGE + 1}</span> to{" "}
                <span className="font-semibold text-dark-text">{Math.min(currentPage * ITEMS_PER_PAGE, filteredEmployees.length)}</span> of{" "}
                <span className="font-semibold text-dark-text">{filteredEmployees.length}</span> employees (Max 15 per page)
              </div>

              {totalPages > 1 && (
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    disabled={currentPage === 1}
                    onClick={() => setCurrentPage((prev) => Math.max(prev - 1, 1))}
                    className="tdo-pager-btn"
                    title="Previous Page"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>

                  {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                    <button
                      key={p}
                      onClick={() => setCurrentPage(p)}
                      className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all border ${
                        currentPage === p
                          ? "border-indigo-500 bg-indigo-600 text-white shadow-sm"
                          : "border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text hover:bg-dark-bg3"
                      }`}
                    >
                      {p}
                    </button>
                  ))}

                  <button
                    disabled={currentPage === totalPages}
                    onClick={() => setCurrentPage((prev) => Math.min(prev + 1, totalPages))}
                    className="tdo-pager-btn"
                    title="Next Page"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
          <WorkfolioScreenshots />
        </div>
        </PC.Provider>
      )}

      </>)}

      {/* ── ACCESS TAB ────────────────────────────────────────────
          Scaffold only. The controls that go here are still being specified;
          this keeps the tab real and navigable in the meantime rather than
          rendering an empty screen. */}
      {mainTab === "screenshots" && <WorkfolioScreenshotsTab isAdmin={auth.user?.role === "admin"} />}

      {mainTab === "access" && <WorkfolioAccessTab isAdmin={auth.user?.role === "admin"} canUseFeature={canFeature} />}

      {/* Keep Workfolio dialogs above the workspace header and loading boundary. */}
      {createPortal(<>
      {/* ========================================================================= */}
      {/* MODAL 1: User Basic Information Modal                                     */}
      {/* ========================================================================= */}
      {canFeature("employee_info") && empInfoTarget && (
        <div onClick={() => setSelectedEmpForInfo(null)} className="fixed inset-0 z-[9999] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 select-none animate-fadeIn">
          <div onClick={(event) => event.stopPropagation()} className="bg-dark-bg2 border border-dark-border rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            {/* Modal Header */}
            <div className="flex items-start justify-between border-b border-dark-border pb-4">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-600 to-purple-600 border border-indigo-400/30 flex items-center justify-center text-xs font-bold text-white shadow-lg">
                  {getAvatarInitials(empInfoTarget.name)}
                </div>
                <div>
                  <h3 className="text-xs font-bold text-dark-text">{empInfoTarget.name}</h3>
                  <div className="text-xs text-dark-text3 flex items-center gap-2 mt-0.5">
                    <span>Workfolio Employee</span>
                    <span>•</span>
                    <span className="text-indigo-300 font-mono font-medium">{data?.period}</span>
                  </div>
                </div>
              </div>
              <button
                onClick={() => setSelectedEmpForInfo(null)}
                className="p-1.5 rounded-xl border border-dark-border bg-dark-bg hover:bg-dark-bg3 text-dark-text3 hover:text-dark-text transition-all"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 4 KPI Highlights replacing total work hours, total idle time, prod score */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {/* Card 1: Productive Apps */}
              <div className="p-3.5 rounded-xl border border-indigo-500/20 bg-indigo-500/10 space-y-1">
                <div className="text-[10px] text-indigo-300 uppercase font-semibold">Productive apps</div>
                <div className="text-xl font-bold font-mono text-indigo-100">{empInfoDistinctProductiveApps}</div>
                <div className="text-[10px] text-indigo-300/80 font-medium">distinct apps/sites</div>
              </div>

              {/* Card 2: Unproductive Apps */}
              <div className="p-3.5 rounded-xl border border-rose-500/20 bg-rose-500/10 space-y-1">
                <div className="text-[10px] text-rose-300 uppercase font-semibold">Unproductive apps</div>
                <div className="text-xl font-bold font-mono text-rose-100">{empInfoDistinctUnproductiveApps}</div>
                <div className="text-[10px] text-rose-300/80 font-medium">distinct apps/sites</div>
              </div>

              {/* Card 3: Productive Time */}
              <div className="p-3.5 rounded-xl border border-indigo-500/20 bg-indigo-500/10 space-y-1">
                <div className="text-[10px] text-indigo-300 uppercase font-semibold">Productive time</div>
                <div className="text-xl font-bold font-mono text-indigo-100">{empInfoTarget.stats.pHoursStr}</div>
                <div className="text-[10px] text-indigo-300/80 font-medium">across the week</div>
              </div>

              {/* Card 4: Unproductive Time */}
              <div className="p-3.5 rounded-xl border border-rose-500/20 bg-rose-500/10 space-y-1">
                <div className="text-[10px] text-rose-300 uppercase font-semibold">Unproductive time</div>
                <div className="text-xl font-bold font-mono text-rose-100">{empInfoTarget.stats.uHoursStr}</div>
                <div className="text-[10px] text-rose-300/80 font-medium">across the week</div>
              </div>
            </div>

            {/* Days Worked Breakdown */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold text-dark-text tracking-wide uppercase flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-indigo-400" /> Worked Days Overview ({empInfoTarget.stats.daysWorked} Active Days)
              </h4>
              <div className="divide-y divide-dark-border/60 border border-dark-border rounded-xl bg-dark-bg overflow-hidden text-xs">
                {empInfoTarget.days.map((d) => (
                  <div key={d.date} className="p-2.5 flex items-center justify-between hover:bg-dark-bg3/30 transition-colors">
                    <div className="flex items-center gap-2.5">
                      <span className="w-12 font-bold font-mono text-dark-text">{d.dayName}</span>
                      <span className="text-dark-text3 font-mono text-[11px]">{d.displayDate}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      {d.idleMin > 0 && (
                        <span className="text-[10px] text-dark-text3 font-mono">idle {d.idle}</span>
                      )}
                      <span className="font-bold font-mono text-indigo-200">{d.work}</span>
                      <span className={`px-2 py-0.5 rounded text-[10px] ${getStatusBadgeClass(d.status, d.workMin)}`}>
                        {d.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Top 20 weekly apps and sites */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold text-dark-text tracking-wide uppercase flex items-center gap-1.5">
                <AppWindow className="w-3.5 h-3.5 text-indigo-400" /> Top Weekly Apps & Sites ({Math.min(empInfoTarget.weeklyApps.length, 20)})
              </h4>
              <div className="space-y-1.5">
                {!empInfoTarget.appsLoaded && data?.source === "api" ? (
                  <p className="text-xs text-dark-text3 px-1 py-2">Loading app usage…</p>
                ) : null}
                {empInfoTarget.weeklyApps.slice(0, 20).map((app) => (
                  <div key={app.app} className="p-2 rounded-xl border border-dark-border bg-dark-bg flex items-center justify-between text-xs">
                    <span className="font-semibold text-dark-text truncate max-w-[260px]">{app.app}</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-indigo-300 font-semibold">{app.dur}</span>
                      {getAppClassificationBadge(app.cls)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: Specific Day Breakdown Modal (with worked days switcher)         */}
      {/* ========================================================================= */}
      {canFeature("day_breakdown") && empDayTarget && (
        <div onClick={() => setSelectedEmpForDay(null)} className="fixed inset-0 z-[9999] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 select-none animate-fadeIn">
          <div onClick={(event) => event.stopPropagation()} className="bg-dark-bg2 border border-dark-border rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            {/* Modal Header */}
            <div className="flex items-start justify-between border-b border-dark-border pb-4">
              <div>
                <div className="text-xs text-indigo-400 font-semibold uppercase tracking-wider">Day Breakdown</div>
                <h3 className="text-xs font-bold text-dark-text flex items-center gap-2 mt-0.5">
                  {empDayTarget.emp.name}
                  <span className="text-xs px-2.5 py-0.5 rounded-full border border-dark-border bg-dark-bg text-dark-text2 font-mono">
                    {empDayTarget.dayRecord?.fullDayName || "Day"}, {empDayTarget.dayRecord?.displayDate}
                  </span>
                </h3>
              </div>
              <button
                onClick={() => setSelectedEmpForDay(null)}
                className="p-1.5 rounded-xl border border-dark-border bg-dark-bg hover:bg-dark-bg3 text-dark-text3 hover:text-dark-text transition-all"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Worked Days Switcher (Interactive Pills showing all worked days) */}
            <div className="space-y-1.5">
              <div className="text-[11px] text-dark-text3 font-medium">Switch Worked Day:</div>
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                {empDayTarget.emp.days.map((d) => {
                  const isSelected = d.date === empDayTarget.date;
                  const isWorked = d.workMin > 0 || d.status === "Productive";

                  return (
                    <button
                      key={d.date}
                      onClick={() => { if (canNow("day_breakdown")) setSelectedEmpForDay({ empName: empDayTarget.emp.name, date: d.date }); }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all border shrink-0 flex items-center gap-1.5 ${
                        isSelected
                          ? "border-indigo-500 bg-indigo-600 text-white shadow-md"
                          : isWorked
                          ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-200 hover:bg-indigo-500/20"
                          : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text2"
                      }`}
                    >
                      <span>{d.dayName} ({d.displayDate})</span>
                      <span className="font-mono text-[10px] opacity-80">{d.work}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Day Stats Card */}
            <div className="grid grid-cols-3 gap-3 p-4 rounded-xl border border-dark-border bg-dark-bg">
              <div>
                <div className="text-[10px] text-dark-text3 uppercase font-medium">Worked Duration</div>
                <div className="text-xs font-bold font-mono text-indigo-300 mt-0.5">
                  {empDayTarget.dayRecord?.work || "00h 00m"}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-dark-text3 uppercase font-medium">Idle Time</div>
                <div className="text-xs font-bold font-mono text-amber-300 mt-0.5">
                  {empDayTarget.dayRecord?.idle || "00h 00m"}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-dark-text3 uppercase font-medium">Day Status</div>
                <div className="mt-1">
                  <span className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${getStatusBadgeClass(empDayTarget.dayRecord?.status || "Unsure", empDayTarget.dayRecord?.workMin || 0)}`}>
                    {empDayTarget.dayRecord?.status || "Unsure"}
                  </span>
                </div>
              </div>
            </div>

            {/* Apps & Sites Used on this Date */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-dark-text tracking-wide uppercase flex items-center gap-1.5">
                  <AppWindow className="w-3.5 h-3.5 text-indigo-400" /> Apps & Sites Usage for {empDayTarget.dayRecord?.displayDate} ({empDayTarget.dayApps.apps.length} items)
                </h4>

                {/* Sub-filter tabs */}
                <div className="flex items-center gap-1 bg-dark-bg p-1 rounded-xl border border-dark-border text-[10px]">
                  <button
                    onClick={() => setDayAppFilter("all")}
                    className={`px-2 py-0.5 rounded-lg transition-all ${dayAppFilter === "all" ? "bg-indigo-600 text-white font-semibold" : "text-dark-text3"}`}
                  >
                    All ({empDayTarget.dayApps.apps.length})
                  </button>
                  <button
                    onClick={() => setDayAppFilter("productive")}
                    className={`px-2 py-0.5 rounded-lg transition-all ${dayAppFilter === "productive" ? "bg-indigo-600 text-white font-semibold" : "text-dark-text3"}`}
                  >
                    Productive
                  </button>
                  <button
                    onClick={() => setDayAppFilter("unproductive")}
                    className={`px-2 py-0.5 rounded-lg transition-all ${dayAppFilter === "unproductive" ? "bg-rose-600 text-white font-semibold" : "text-dark-text3"}`}
                  >
                    Unproductive
                  </button>
                </div>
              </div>

              {/* Apps Table */}
              <div className="border border-dark-border rounded-xl bg-dark-bg overflow-hidden max-h-64 overflow-y-auto">
                {empDayTarget.dayApps.apps.length === 0 ? (
                  <div className="p-6 text-center text-dark-text3 text-xs">
                    {!empDayTarget.emp.appsLoaded && data?.source === "api"
                      ? "Loading app usage…"
                      : "No itemized app/site records logged for this day."}
                  </div>
                ) : (
                  <ColorableTable id="ProductivityPage-2"><table className="w-full text-left text-xs border-collapse">
                    <thead className="sticky top-0 bg-dark-bg2 border-b border-dark-border text-[10px] font-semibold text-dark-text3 uppercase">
                      <tr>
                        <th className="py-2.5 px-2">App / Website Name</th>
                        <th className="py-2.5 px-2">Duration</th>
                        <th className="py-2.5 px-2">Classification</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-dark-border/50">
                      {empDayTarget.dayApps.apps
                        .filter((a) => {
                          if (dayAppFilter === "productive") return a.cls.toLowerCase().includes("productive") && !a.cls.toLowerCase().includes("unproductive");
                          if (dayAppFilter === "unproductive") return a.cls.toLowerCase().includes("unproductive");
                          return true;
                        })
                        .map((app, idx) => (
                          <tr key={idx} className="hover:bg-dark-bg3/50 transition-colors h-10">
                            <td className="py-2 px-2 font-semibold text-dark-text">{app.app}</td>
                            <td className="py-2 px-2 font-mono text-indigo-300">{app.dur}</td>
                            <td className="py-2 px-2">{getAppClassificationBadge(app.cls)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table></ColorableTable>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 3: Whole Week Apps & Sites Usage Modal                              */}
      {/* ========================================================================= */}
      {canFeature("weekly_apps") && empWeeklyAppsTarget && (
        <div onClick={() => setSelectedEmpForWeeklyApps(null)} className="fixed inset-0 z-[9999] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 select-none animate-fadeIn">
          <div onClick={(event) => event.stopPropagation()} className="bg-dark-bg2 border border-dark-border rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            {/* Modal Header */}
            <div className="flex items-start justify-between border-b border-dark-border pb-4">
              <div>
                <div className="text-xs text-indigo-400 font-semibold uppercase tracking-wider">Weekly App Analytics</div>
                <h3 className="text-xs font-bold text-dark-text flex items-center gap-2 mt-0.5">
                  {empWeeklyAppsTarget.name}
                  <span className="text-xs px-2.5 py-0.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 text-indigo-300 font-mono">
                    Whole Week Summary
                  </span>
                </h3>
              </div>
              <button
                onClick={() => setSelectedEmpForWeeklyApps(null)}
                className="p-1.5 rounded-xl border border-dark-border bg-dark-bg hover:bg-dark-bg3 text-dark-text3 hover:text-dark-text transition-all"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Category totals summary */}
            <div className="grid grid-cols-3 gap-3">
              <div className="p-3 rounded-xl border border-indigo-500/20 bg-indigo-500/10 text-center">
                <div className="text-[10px] text-indigo-300 font-semibold uppercase">Productive Apps</div>
                <div className="text-xs font-bold font-mono text-indigo-200 mt-0.5">{empWeeklyAppsTarget.stats.pHoursStr}</div>
              </div>
              <div className="p-3 rounded-xl border border-amber-500/20 bg-amber-500/10 text-center">
                <div className="text-[10px] text-amber-300 font-semibold uppercase">Neutral Apps</div>
                <div className="text-xs font-bold font-mono text-amber-200 mt-0.5">{empWeeklyAppsTarget.stats.nHoursStr}</div>
              </div>
              <div className="p-3 rounded-xl border border-rose-500/20 bg-rose-500/10 text-center">
                <div className="text-[10px] text-rose-300 font-semibold uppercase">Unproductive Apps</div>
                <div className="text-xs font-bold font-mono text-rose-200 mt-0.5">{empWeeklyAppsTarget.stats.uHoursStr}</div>
              </div>
            </div>

            {/* App Filter Selector */}
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold text-dark-text uppercase tracking-wide">
                All Itemized Apps ({empWeeklyAppsTarget.weeklyApps.length})
              </div>
              <div className="flex items-center gap-1 bg-dark-bg p-1 rounded-xl border border-dark-border text-[10px]">
                <button
                  onClick={() => setWeeklyAppFilter("all")}
                  className={`px-2.5 py-1 rounded-lg transition-all ${weeklyAppFilter === "all" ? "bg-indigo-600 text-white font-semibold" : "text-dark-text3"}`}
                >
                  All Apps
                </button>
                <button
                  onClick={() => setWeeklyAppFilter("productive")}
                  className={`px-2.5 py-1 rounded-lg transition-all ${weeklyAppFilter === "productive" ? "bg-indigo-600 text-white font-semibold" : "text-dark-text3"}`}
                >
                  Productive
                </button>
                <button
                  onClick={() => setWeeklyAppFilter("unproductive")}
                  className={`px-2.5 py-1 rounded-lg transition-all ${weeklyAppFilter === "unproductive" ? "bg-rose-600 text-white font-semibold" : "text-dark-text3"}`}
                >
                  Unproductive
                </button>
              </div>
            </div>

            {/* Weekly Apps List Table */}
            <div className="border border-dark-border rounded-xl bg-dark-bg overflow-hidden max-h-72 overflow-y-auto">
              <ColorableTable id="ProductivityPage-3"><table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 bg-dark-bg2 border-b border-dark-border text-[10px] font-semibold text-dark-text3 uppercase">
                  <tr>
                    <th className="py-2.5 px-2">App / Site Name</th>
                    <th className="py-2.5 px-2">Total Duration</th>
                    <th className="py-2.5 px-2">Classification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-dark-border/50">
                  {!empWeeklyAppsTarget.appsLoaded && data?.source === "api" && (
                    <tr>
                      <td colSpan={3} className="px-3 py-6 text-center text-xs text-dark-text3">Loading app usage…</td>
                    </tr>
                  )}
                  {empWeeklyAppsTarget.weeklyApps
                    .filter((a) => {
                      if (weeklyAppFilter === "productive") return a.cls.toLowerCase().includes("productive") && !a.cls.toLowerCase().includes("unproductive");
                      if (weeklyAppFilter === "unproductive") return a.cls.toLowerCase().includes("unproductive");
                      return true;
                    })
                    .map((app, idx) => (
                      <tr key={idx} className="hover:bg-dark-bg3/50 transition-colors h-10">
                        <td className="py-2 px-2 font-semibold text-dark-text">{app.app}</td>
                        <td className="py-2 px-2 font-mono text-indigo-300 font-bold">{app.dur}</td>
                        <td className="py-2 px-2">{getAppClassificationBadge(app.cls)}</td>
                      </tr>
                    ))}
                </tbody>
              </table></ColorableTable>
            </div>
          </div>
        </div>
      )}
      </>, document.body)}
    </div>
</PageLoadingBoundary>
  );
}
