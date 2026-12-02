import ColorableTable from "../components/table/ColorableTable";
import { CollectionSkeleton } from "./skeletons/OperationsSkeletons";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FocusEvent } from "react";
import { AppWindow, ArrowDown, ArrowLeft, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight, Columns3, Palette, Plus, RefreshCw, Smile, Users } from "lucide-react";
import { api, ApiError } from "../lib/api";
import type { useAuth } from "../hooks/useAuth";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import { AnchoredPopover } from "../components/ui/AnchoredPopover";
import { ProductTablePagination } from "../components/ProductTableChrome";
import { useTeamWeekControls, useTeamWeekRange } from "../components/teamAutomationFilters";
import WorkfolioEmployeeDetail from "../components/custom-pages/WorkfolioEmployeeDetail";
import { WorkfolioRecordModal } from "../components/custom-pages/WorkfolioRecordModal";
import { Filters } from "../components/custom-pages/Filters";
import { EmojiLibraryPicker } from "../components/custom-pages/EmojiLibraryPicker";
import { DraggableColorPicker } from "../components/custom-pages/DraggableColorPicker";
import { appClassification, appHistoryQuality, formatDuration, idleShareLabel, mergeAppHistories, mergeSnapshots, mergeSourceFreshness, metricsForEmployee, presetRange, sourceFreshness, splitDateRange, WORKFOLIO_DATE_PRESETS, type WorkfolioEmployeeRecord, type WorkfolioSnapshot } from "../lib/workfolioCustomTemplate";
import type { WorkfolioReviewSummary } from "../lib/workfolioReviews";

type Props = { pageId: string; title: string; auth: ReturnType<typeof useAuth>; embedded?: boolean };
type Metric = "tracked" | "productive" | "unproductive" | "neutral" | "idle";
type Signal = "all" | Metric | "openFlags";
type TeamColumn = Metric | "recordChecks";
type AppHistory = Awaited<ReturnType<typeof api.customPageWorkfolio.getApps>>;
type AppUsage = { app: string; classification: string; minutes: number | null; partial: boolean; people: Map<string, { employee: WorkfolioEmployeeRecord; minutes: number | null; days: Set<string> }> };
const METRICS: { id: Metric; label: string; tone: string }[] = [
  { id: "tracked", label: "Tracked time", tone: "text-dark-text" },
  { id: "productive", label: "Productive apps", tone: "text-emerald-600 dark:text-emerald-400" },
  { id: "unproductive", label: "Unproductive apps", tone: "text-rose-600 dark:text-rose-400" },
  { id: "neutral", label: "Neutral apps", tone: "text-amber-600 dark:text-amber-400" },
  { id: "idle", label: "Recorded idle", tone: "text-sky-600 dark:text-sky-400" },
];
const REPORTING_WINDOWS = [7, 14, 30, 60, 90] as const;
const TEAM_COLUMNS: ReadonlyArray<{ id: TeamColumn; label: string }> = [
  ...METRICS.map(metric => ({ id: metric.id, label: metric.label })),
  { id: "recordChecks", label: "Record checks" },
];
const DEFAULT_TEAM_COLUMNS = TEAM_COLUMNS.map(column => column.id);
const identity = (employee: WorkfolioEmployeeRecord) => employee.email?.toLowerCase() || employee.name;
const employeeLabel = (employee: WorkfolioEmployeeRecord) => employee.name?.trim() || employee.email?.trim() || "Name unavailable";
const share = (minutes: number | null, total: number | null) => minutes === null || total === null ? "Share unknown" : total <= 0 ? "No classified app time" : `${Math.round(minutes / total * 100)}% of classified app time`;

export default function WorkfolioCustomTemplatePage({ pageId, title, auth, embedded = false }: Props) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "productivity");
  const canFeature = (name: string) => {
    if (!canUseDashboardFeature(dashboard, `can_feature_productivity_${name}`, auth.user?.role, auth.sections?.productivity, dashboards, { requireDashboardEnabled: false })) return false;
    let key: string | null | undefined = `can_feature_productivity_${name}`;
    const visited = new Set<string>();
    while (key) {
      if (visited.has(key) || !isDashboardTabOn(dashboards, "productivity", key.replace(/^can_feature_productivity_/, ""))) return false;
      visited.add(key);
      key = dashboard?.features?.find(feature => feature.key === key)?.parent_key;
    }
    return true;
  };
  const canRead = canFeature("overview");
  const canRefresh = canFeature("refresh");
  const canViewScreenshots = auth.user?.role === "admin" && canFeature("screenshots");
  const canCustomize = Boolean(auth.user && ["admin", "manager"].includes(auth.user.role) && auth.canEdit("custom_pages") && auth.canEdit("productivity"));
  const [reportingWeek, setReportingWeek] = useTeamWeekRange();
  const [customRange, setRange] = useState(reportingWeek);
  const [preset, setPreset] = useState("week");
  const range = preset === "week" ? reportingWeek : customRange;
  useTeamWeekControls(canRead && preset === "week");
  const [snapshot, setSnapshot] = useState<WorkfolioSnapshot | null>(null);
  const reportingTimeZone = snapshot?.reporting_timezone;
  const [loadedRange, setLoadedRange] = useState(range);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [clockNow, setClockNow] = useState(Date.now);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const reading = useRef(false);
  const loadController = useRef<AbortController | null>(null);
  const forceApps = useRef(false);
  const [tab, setTab] = useState<"team" | "apps">("team");
  const [reviewSummary, setReviewSummary] = useState<WorkfolioReviewSummary | null>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [person, setPerson] = useState("");
  const [team, setTeam] = useState("");
  const [signal, setSignal] = useState<Signal>("all");
  const [sort, setSort] = useState<Metric | "name" | "unproductiveShare">("unproductive");
  const [ascending, setAscending] = useState(false);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<{ employee: WorkfolioEmployeeRecord; date?: string; app?: string } | null>(null);
  const [histories, setHistories] = useState<Record<string, AppHistory>>({});
  const historyCache = useRef<Record<string, AppHistory>>({});
  const [appErrors, setAppErrors] = useState<Record<string, string>>({});
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsRevision, setAppsRevision] = useState(0);
  const [classification, setClassification] = useState("All");
  const [expandedApp, setExpandedApp] = useState("");
  const [visibleTeamColumns, setVisibleTeamColumns] = useState<TeamColumn[]>(DEFAULT_TEAM_COLUMNS);
  const [draftTeamColumns, setDraftTeamColumns] = useState<TeamColumn[]>(DEFAULT_TEAM_COLUMNS);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [columnsSaving, setColumnsSaving] = useState(false);
  const [columnsError, setColumnsError] = useState("");
  const columnsMenuRef = useRef<HTMLDivElement>(null);
  const [columnSubView, setColumnSubView] = useState<{ column: string; mode: "emoji" | "color" } | null>(null);
  const [columnOverrides, setColumnOverrides] = useState<Record<string, { emoji?: string; color?: string }>>(() => {
    try {
      const raw = localStorage.getItem(`custom-page:${pageId}:column-overrides`);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const updateColumnOverride = useCallback((column: string, patch: { emoji?: string | null; color?: string | null }) => {
    setColumnOverrides(prev => {
      const current = prev[column] || {};
      const nextItem = { ...current };
      if ("emoji" in patch) {
        if (patch.emoji) nextItem.emoji = patch.emoji;
        else delete nextItem.emoji;
      }
      if ("color" in patch) {
        if (patch.color) nextItem.color = patch.color;
        else delete nextItem.color;
      }
      const nextOverrides = { ...prev };
      if (Object.keys(nextItem).length > 0) nextOverrides[column] = nextItem;
      else delete nextOverrides[column];

      try {
        localStorage.setItem(`custom-page:${pageId}:column-overrides`, JSON.stringify(nextOverrides));
      } catch {}

      return nextOverrides;
    });
    if (canCustomize) void api.customPages.patchWorkspace(pageId, { column_overrides: { [column]: patch } }).catch(reason => {
      setColumnsError(reason instanceof Error ? reason.message : "Column preferences could not be saved.");
    });
  }, [pageId, canCustomize]);

  useEffect(() => {
    let cancelled = false;
    void api.customPages.getWorkspace(pageId).then(({ config }) => {
      if (cancelled) return;
      const saved = Array.isArray(config.workfolio_visible_columns)
        ? config.workfolio_visible_columns.filter((column: unknown): column is TeamColumn => DEFAULT_TEAM_COLUMNS.includes(column as TeamColumn))
        : [];
      const next = saved.length ? saved : DEFAULT_TEAM_COLUMNS;
      setVisibleTeamColumns(next);
      setDraftTeamColumns(next);
      if (config.column_overrides && typeof config.column_overrides === "object") {
        setColumnOverrides(prev => ({ ...config.column_overrides, ...prev }));
      }
    }).catch(() => {
      // The data view remains usable when optional view preferences cannot load.
    });
    return () => { cancelled = true; };
  }, [pageId]);

  useEffect(() => {
    if (!columnsOpen) return;
    const close = (event: PointerEvent) => {
      if (!columnsMenuRef.current?.contains(event.target as Node)) setColumnsOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [columnsOpen]);

  const openColumns = () => {
    setDraftTeamColumns(visibleTeamColumns);
    setColumnsError("");
    setColumnsOpen(true);
  };
  const saveColumns = async () => {
    if (!draftTeamColumns.length || columnsSaving) return;
    if (!canCustomize) {
      setVisibleTeamColumns(draftTeamColumns);
      setColumnsOpen(false);
      return;
    }
    setColumnsSaving(true);
    setColumnsError("");
    try {
      await api.customPages.patchWorkspace(pageId, { workfolio_visible_columns: draftTeamColumns });
      setVisibleTeamColumns(draftTeamColumns);
      setColumnsOpen(false);
    } catch (reason) {
      setColumnsError(reason instanceof Error ? reason.message : "Visible columns could not be saved.");
    } finally {
      setColumnsSaving(false);
    }
  };

  const load = useCallback(async (force = false) => {
    if (!canRead || reading.current) return;
    const id = ++requestId.current;
    reading.current = true;
    const controller = new AbortController();
    loadController.current = controller;
    setLoading(true);
    try {
      const responses: WorkfolioSnapshot[] = [];
      for (const chunk of splitDateRange(range.start, range.end)) {
        const response = await api.customPageWorkfolio.getProductivity(pageId, chunk.start, chunk.end, force, controller.signal);
        if (id !== requestId.current) return;
        if (response.source !== "api" || response.date_filter_applied !== true) {
          throw new Error("Workfolio did not return API data for the requested reporting dates.");
        }
        responses.push(response);
      }
      const result = mergeSnapshots(responses);
      if (id !== requestId.current) return;
      setLoadedRange(range);
      setSnapshot(result);
      setLoadedAt(new Date());
      setError("");
      if (force) { forceApps.current = true; setAppsRevision(value => value + 1); }
    } catch (reason) {
      if (id !== requestId.current) return;
      if (reason instanceof ApiError && [401, 403].includes(reason.status)) setSnapshot(null);
      setError(reason instanceof Error ? reason.message : "Workfolio could not be loaded.");
    } finally {
      if (id === requestId.current) { reading.current = false; setLoading(false); }
    }
  }, [canRead, pageId, range.start, range.end]);

  useEffect(() => {
    if (reportingTimeZone && preset !== "custom" && preset !== "week") {
      const next = presetRange(preset, new Date(), reportingTimeZone);
      if (next.start !== range.start || next.end !== range.end) { setRange(next); return; }
    }
    reading.current = false;
    void load();
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      if (preset !== "custom" && preset !== "week") {
        const next = presetRange(preset, new Date(), reportingTimeZone);
        if (next.start !== range.start || next.end !== range.end) { setRange(next); return; }
      }
      void load();
    };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { requestId.current += 1; loadController.current?.abort(); reading.current = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [load, preset, reportingTimeZone]);

  useEffect(() => { setPerson(""); setPage(1); }, [range.start, range.end]);
  useEffect(() => { setReviewSummary(null); }, [pageId, loadedRange.start, loadedRange.end]);
  useEffect(() => { setPage(1); }, [query, person, team, signal, sort, ascending]);
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const allEmployees = useMemo(() => Object.values(snapshot?.employees || {}), [snapshot]);
  const employees = useMemo(() => allEmployees.filter(employee => !team || (snapshot?.team_status === "available" && employee.teams?.some(membership => membership.id === team))), [allEmployees, team, snapshot?.team_status]);
  const allowedEmployeeEmails = useMemo(() => team ? snapshot?.team_status === "available" ? employees.flatMap(employee => employee.email ? [employee.email.trim().toLowerCase()] : []) : null : undefined, [team, employees, snapshot?.team_status]);
  useEffect(() => {
    if (!canRead || !snapshot || tab !== "team") return;
    const controller = new AbortController();
    void api.customPageWorkfolio.getReviewSummary(pageId, loadedRange.start, loadedRange.end, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      const allowed = allowedEmployeeEmails === undefined ? null : new Set(allowedEmployeeEmails || []);
      const counts = result.open_by_employee && allowedEmployeeEmails !== null
        ? Object.fromEntries(Object.entries(result.open_by_employee).filter(([email]) => !allowed || allowed.has(email))) : null;
      setReviewSummary({ ...result, open_by_employee: counts, open_flags: counts ? Object.values(counts).reduce((total, count) => total + count, 0) : null,
        employees_with_open_flags: counts ? Object.keys(counts).length : null, stale: result.stale || sourceFreshness(result).stale || allowedEmployeeEmails === null });
    }).catch(() => { if (!controller.signal.aborted) setReviewSummary(current => current ? { ...current, stale: true } : null); });
    return () => controller.abort();
  }, [canRead, pageId, tab, loadedAt, loadedRange.start, loadedRange.end, allowedEmployeeEmails]);
  useEffect(() => {
    if (snapshot?.team_status === "available" && team && !snapshot.teams?.some(item => item.id === team)) setTeam("");
  }, [snapshot, team]);
  useEffect(() => { if (person && !employees.some(employee => identity(employee) === person)) setPerson(""); }, [employees, person]);
  const employeeKey = employees.map(identity).sort().join("|");
  const employeeRef = useRef(employees);
  employeeRef.current = employees;

  useEffect(() => {
    historyCache.current = {};
    setHistories({}); setAppErrors({}); setAppsLoading(false);
  }, [pageId, loadedRange.start, loadedRange.end]);

  useEffect(() => { historyCache.current = {}; setAppErrors({}); }, [appsRevision]);

  useEffect(() => {
    if (tab !== "apps") return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible" && !appsLoading) setAppsRevision(value => value + 1); }, 120_000);
    return () => window.clearInterval(timer);
  }, [tab, appsLoading]);

  useEffect(() => {
    if (tab !== "apps" || !canRead || !snapshot) { setAppsLoading(false); return; }
    let cancelled = false;
    const controller = new AbortController();
    const force = forceApps.current && canRefresh;
    forceApps.current = false;
    const people = employeeRef.current.filter(employee => employee.email && (!person || identity(employee) === person) && (!["ok", "empty"].includes(historyCache.current[identity(employee)]?.apps_status) || sourceFreshness(historyCache.current[identity(employee)]).stale));
    if (!people.length) { setAppsLoading(false); return; }
    setAppsLoading(true);
    let cursor = 0;
    const worker = async () => {
      while (cursor < people.length && !cancelled) {
        const employee = people[cursor++];
        try {
          const chunks: AppHistory[] = [];
          for (const chunk of splitDateRange(loadedRange.start, loadedRange.end)) {
            if (cancelled) return;
            chunks.push(await api.customPageWorkfolio.getApps(pageId, chunk.start, chunk.end, employee.email!, force, false, controller.signal));
          }
          if (cancelled) return;
          const result = mergeAppHistories(chunks);
          historyCache.current[identity(employee)] = result;
          setHistories(current => ({ ...current, [identity(employee)]: result }));
          setAppErrors(current => { const next = { ...current }; delete next[identity(employee)]; return next; });
        } catch (reason) {
          if (!cancelled) setAppErrors(current => ({ ...current, [identity(employee)]: reason instanceof Error ? reason.message : "App history unavailable" }));
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(3, people.length) }, worker)).finally(() => {
      if (!cancelled) setAppsLoading(false);
    });
    return () => { cancelled = true; controller.abort(); };
  }, [tab, canRead, canRefresh, pageId, employeeKey, loadedRange.start, loadedRange.end, person, appsRevision]);

  const metricRows = useMemo(() => employees.map(employee => ({ employee, metrics: metricsForEmployee(employee) })), [employees]);
  const rows = useMemo(() => metricRows.map(({ employee, metrics }) => {
    const quality = appHistoryQuality(employee, histories[identity(employee)], appErrors[identity(employee)], clockNow);
    return { employee, metrics: { ...metrics, issues: [...new Set([...metrics.issues, ...quality.issues])] }, appCheckPending: quality.pending };
  }), [metricRows, histories, appErrors, clockNow]);
  const openFlagCount = (employee: WorkfolioEmployeeRecord): number | null => {
    const email = employee.email?.trim().toLowerCase();
    return email && reviewSummary?.open_by_employee ? reviewSummary.open_by_employee[email] ?? 0 : null;
  };
  const scopedRows = rows.filter(row => !person || identity(row.employee) === person);
  const visibleRows = scopedRows.filter(({ employee, metrics }) => {
    if (query && !`${employee.name} ${employee.email || ""}`.toLowerCase().includes(query.toLowerCase())) return false;
    if (signal === "openFlags") return (openFlagCount(employee) ?? 0) > 0;
    return signal === "all" || (metrics[signal] ?? 0) > 0;
  }).sort((a, b) => {
    if (sort === "name") return a.employee.name.localeCompare(b.employee.name) * (ascending ? 1 : -1);
    const av = sort === "unproductiveShare" ? a.metrics.unproductive !== null && a.metrics.appTotal ? a.metrics.unproductive / a.metrics.appTotal : null : a.metrics[sort];
    const bv = sort === "unproductiveShare" ? b.metrics.unproductive !== null && b.metrics.appTotal ? b.metrics.unproductive / b.metrics.appTotal : null : b.metrics[sort];
    if (av === null) return bv === null ? 0 : 1;
    if (bv === null) return -1;
    return (av - bv) * (ascending ? 1 : -1) || a.employee.name.localeCompare(b.employee.name);
  });
  const totals = METRICS.map(metric => {
    const known = scopedRows.filter(row => row.metrics[metric.id] !== null);
    return { ...metric, total: known.length ? known.reduce((sum, row) => sum + row.metrics[metric.id]!, 0) : null, missing: scopedRows.filter(row => row.metrics[metric.id] === null || row.metrics.partial).length };
  });
  const scopedHistories = scopedRows.map(({ employee }) => histories[identity(employee)]).filter(Boolean);
  const appsFreshness = sourceFreshness(mergeSourceFreshness(scopedHistories), clockNow);
  const appUsages = useMemo(() => {
    const aggregate = new Map<string, AppUsage>();
    for (const employee of employees) {
      if (person && identity(employee) !== person) continue;
      const history = histories[identity(employee)];
      const days = history?.appDays;
      for (const [date, group] of Object.entries(days || {})) {
        for (const entry of group.apps || []) {
          const duration = typeof entry.durMin === "number" && Number.isFinite(entry.durMin) && entry.durMin >= 0 && entry.durMin <= 1440 ? entry.durMin : null;
          const category = appClassification(entry.cls);
          const key = JSON.stringify([entry.app, category]);
          let usage = aggregate.get(key);
          if (!usage) { usage = { app: entry.app, classification: category, minutes: null, partial: false, people: new Map() }; aggregate.set(key, usage); }
          const record = usage.people.get(identity(employee)) || { employee, minutes: null, days: new Set<string>() };
          if (duration !== null) {
            usage.minutes = (usage.minutes ?? 0) + duration;
            record.minutes = (record.minutes ?? 0) + duration;
          } else usage.partial = true;
          record.days.add(date); usage.people.set(identity(employee), record);
        }
      }
    }
    return [...aggregate.values()].filter(usage => (classification === "All" || usage.classification === classification) && (!query || usage.app.toLowerCase().includes(query.toLowerCase()))).sort((a, b) => (b.minutes ?? -1) - (a.minutes ?? -1) || a.app.localeCompare(b.app));
  }, [employees, histories, person, classification, query]);
  const appsMissing = scopedRows.filter(({ employee }) => !employee.email || !histories[identity(employee)] || !["ok", "empty"].includes(histories[identity(employee)].apps_status) || appErrors[identity(employee)]).length;
  const appsStatus = appsLoading ? "Loading…" : appsMissing ? "Incomplete data"
    : scopedHistories.length && !appsFreshness.known ? "Unverified data"
    : scopedHistories.length && appsFreshness.stale ? "Stale data" : null;
  const loadedPreset = loadedRange.start === reportingWeek.start && loadedRange.end === reportingWeek.end ? "week"
    : WORKFOLIO_DATE_PRESETS.find(([id]) => {
      if (id === "week") return false;
      const value = presetRange(id, new Date(), reportingTimeZone);
      return value.start === loadedRange.start && value.end === loadedRange.end;
    })?.[0] || "custom";
  const selectedEmployee = selected ? employees.find(employee => identity(employee) === identity(selected.employee)) : null;
  const selectedEmployeeIndex = selectedEmployee ? employees.findIndex(employee => identity(employee) === identity(selectedEmployee)) : -1;
  const reviewEmployee = employees.find(employee => identity(employee) === person);
  const reviewEmployeeEmail = person ? reviewEmployee?.email || "" : undefined;
  const scopedOpenFlags = person ? reviewEmployee ? openFlagCount(reviewEmployee) : null : reviewSummary?.open_flags ?? null;
  const scopedReviewEmployees = person ? scopedOpenFlags === null ? null : Number(scopedOpenFlags > 0) : reviewSummary?.employees_with_open_flags ?? null;
  const reviewAvailability = person && !reviewEmployeeEmail ? "Employee email unavailable" : !reviewSummary ? "Review data not loaded" : reviewSummary.stale ? "Review data unavailable" : !reviewSummary.enabled ? "Rules disabled" : "Review data unavailable";
  const showFlaggedEmployees = () => {
    setTab("team"); setSignal("openFlags"); setQuery("");
    detailsRef.current?.scrollTo({ top: 0 });
  };
  const lastPage = Math.max(1, Math.ceil(visibleRows.length / 25));
  const activePage = Math.min(page, lastPage);
  const setSorting = (metric: Metric | "name") => { if (sort === metric) setAscending(value => !value); else { setSort(metric); setAscending(metric === "name"); } };
  const sortIcon = (metric: Metric | "name") => sort !== metric ? <ArrowUpDown size={11} /> : ascending ? <ArrowUp size={11} /> : <ArrowDown size={11} />;
  const applyRange = (start: string, end: string, nextPreset = "custom") => {
    try {
      splitDateRange(start, end);
      if (nextPreset === "week") setReportingWeek({ start, end });
      setPreset(nextPreset); setRange({ start, end }); setError("");
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Select a valid date range."); }
  };

  if (!canRead) return <div className="grid min-h-80 place-items-center p-6 text-sm text-dark-text3">Workfolio Overview access is required to open this template.</div>;

  return <div className={`h-full min-h-0 overflow-y-auto bg-dark-bg text-dark-text ${embedded ? "p-3" : "p-4 lg:p-6"}`}>
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1680px] flex-col gap-4">
      <div role="region" aria-label="Workfolio summary" className="relative z-20 shrink-0 space-y-4">
      <Filters
        title={title}
        description="Team time, apps and activity evidence"
        identityIcon={<span className="grid h-10 w-10 place-items-center rounded-xl border border-indigo-500/20 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"><Users size={19} /></span>}
        meta={loadedAt ? <span>Loaded {loadedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {reportingTimeZone || "Workfolio"} reporting dates</span> : undefined}
        period={{ value: REPORTING_WINDOWS.includes(Number(preset) as typeof REPORTING_WINDOWS[number]) ? Number(preset) : null, options: REPORTING_WINDOWS, label: "Analytics", disabled: loading, onChange: days => { const next = presetRange(String(days), new Date(), reportingTimeZone); applyRange(next.start, next.end, String(days)); } }}
        dateRange={{ startDate: range.start, endDate: range.end, onChange: (start, end) => { const next = presetRange("today", new Date(), reportingTimeZone); applyRange(start || next.start, end || next.end); } }}
        columnsMenu={{
          columns: TEAM_COLUMNS.map(c => c.label),
          visibleColumns: visibleTeamColumns.map(id => TEAM_COLUMNS.find(c => c.id === id)?.label || id),
          onToggleColumn: colLabel => {
            const matched = TEAM_COLUMNS.find(c => c.label === colLabel);
            if (!matched) return;
            const next = visibleTeamColumns.includes(matched.id)
              ? visibleTeamColumns.filter(id => id !== matched.id)
              : [...visibleTeamColumns, matched.id];
            if (next.length > 0) {
              setVisibleTeamColumns(next);
              if (canCustomize) void api.customPages.patchWorkspace(pageId, { workfolio_visible_columns: next }).catch(reason => setColumnsError(String(reason)));
            }
          },
          onShowAll: () => {
            setVisibleTeamColumns(DEFAULT_TEAM_COLUMNS);
            if (canCustomize) void api.customPages.patchWorkspace(pageId, { workfolio_visible_columns: DEFAULT_TEAM_COLUMNS }).catch(reason => setColumnsError(String(reason)));
          },
          columnOverrides,
          onUpdateOverride: updateColumnOverride,
          canAddColumn: false,
        }}
        primaryActions={<div className="flex h-10 shrink-0 items-center gap-1 rounded-lg border border-dark-border bg-dark-bg3 p-1" aria-label="Workfolio quick dates">{[["today", "Today"], ["yesterday", "Yesterday"], ["week", "Reporting week"]].map(([id, label]) => <button key={id} type="button" aria-pressed={preset === id} disabled={loading} onClick={() => { const next = id === "week" ? reportingWeek : presetRange(id, new Date(), reportingTimeZone); applyRange(next.start, next.end, id); }} className={`h-8 rounded-md px-2.5 text-[10px] font-semibold transition-colors disabled:opacity-45 ${preset === id ? "bg-indigo-500/10 text-indigo-700 ring-1 ring-indigo-400/40 dark:bg-indigo-500/20 dark:text-indigo-200" : "text-dark-text3 hover:bg-dark-bg2 hover:text-dark-text"}`}>{label}</button>)}</div>}
        onRefresh={() => load(canRefresh)}
        refreshing={loading}
        onCustomize={!embedded ? openColumns : undefined}
        customizeLabel="Customize view"
        search={{ value: query, onChange: value => { setQuery(value); setPage(1); }, placeholder: tab === "apps" ? "Search apps and websites..." : "Search employee or email...", ariaLabel: tab === "apps" ? "Search apps and websites" : "Search employees" }}
        filterControls={<>{snapshot?.team_status === "available" && <CustomDropdown ariaLabel="Filter by team" value={team} onChange={value => { setTeam(value); setPerson(""); setSelected(null); setPage(1); }} rows={5} align="end" options={[{ value: "", label: "All teams" }, ...(snapshot.teams || []).map(item => ({ value: item.id, label: item.name }))]} className="z-30 w-60 shrink-0 [&>div:first-child]:h-9 [&>div:first-child]:px-3" />}<CustomDropdown ariaLabel="Filter by employee" value={person} onChange={value => { setPerson(value); setPage(1); }} rows={5} align="end" options={[{ value: "", label: "All employees" }, ...employees.map(employee => ({ value: identity(employee), label: employee.name || "Name unavailable" }))]} className="z-30 w-60 shrink-0 [&>div:first-child]:h-9 [&>div:first-child]:px-3" />{tab === "team" && <select aria-label="Sort employees" value={sort} onChange={event => { setSort(event.target.value as typeof sort); setAscending(event.target.value === "name"); }} className="input-field h-9 text-xs"><option value="unproductive">Most unproductive time</option><option value="unproductiveShare">Highest unproductive share</option><option value="idle">Most idle time</option><option value="tracked">Most tracked time</option><option value="productive">Most productive time</option><option value="neutral">Most neutral time</option><option value="name">Employee name</option></select>}{tab === "apps" && <select aria-label="App classification" value={classification} onChange={event => setClassification(event.target.value)} className="input-field h-9 text-xs">{["All", "Productive", "Unproductive", "Neutral", "Unclassified"].map(value => <option key={value}>{value}</option>)}</select>}</>}
        hasActiveFilters={Boolean(query || team || person || signal !== "all" || classification !== "All")}
        onClearFilters={() => { setQuery(""); setTeam(""); setPerson(""); setSignal("all"); setClassification("All"); setPage(1); }}
        queryActions={tab === "apps" ? <><button type="button" disabled={appsLoading} onClick={() => { forceApps.current = true; setAppsRevision(value => value + 1); }} className="btn-secondary inline-flex h-9 items-center gap-1.5"><RefreshCw size={12} className={appsLoading ? "animate-spin" : ""} />Reload apps</button>{appsStatus && <span role="status" title="Some app records may be incomplete, unavailable or stale. Reload apps or open employee details to verify the source." className="rounded-md bg-amber-500/10 px-2 py-1 text-[10px] font-medium text-amber-700 dark:text-amber-300">{appsStatus}</span>}</> : undefined}
      />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{totals.map(metric => <button key={metric.id} type="button" disabled={!snapshot} onClick={() => { setTab("team"); setSignal(metric.id); setSort(metric.id); setAscending(false); }} className="rounded-xl border border-dark-border bg-dark-bg2 p-4 text-left transition-colors hover:border-indigo-500/40 disabled:opacity-50"><span className="text-[10px] font-semibold text-dark-text3">{metric.label}</span><strong className={`mt-2 block text-xl font-bold tabular-nums ${metric.tone}`}>{formatDuration(metric.total)}</strong><span className="mt-1 block text-[9px] text-dark-text3">{metric.missing ? `${metric.missing} employees partial or unknown · known total` : metric.id === "idle" ? "As recorded by Workfolio" : metric.id === "tracked" ? "Reported separately from apps" : "Recorded app duration"}</span></button>)}<button type="button" disabled={!snapshot || scopedReviewEmployees === null} onClick={showFlaggedEmployees} className="rounded-xl border border-dark-border bg-dark-bg2 p-4 text-left hover:border-amber-500/40 disabled:opacity-50"><span className="text-[10px] font-semibold text-dark-text3">Employees with open review flags</span><strong className="mt-2 block text-xl font-bold tabular-nums">{scopedReviewEmployees ?? "—"}</strong><span className="mt-1 block text-[9px] text-dark-text3">{scopedReviewEmployees === null ? reviewAvailability : reviewSummary?.stale ? "Saved review counts · may be stale" : "Click to filter employee rows"}</span></button></div>
      </div>

      <div ref={detailsRef} role="region" aria-label="Workfolio details" tabIndex={0} className="min-h-24 flex-1 space-y-4 overflow-y-auto overscroll-contain pb-1">
      <section className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border px-4 py-3">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Workfolio views">
            {([["team", "Team overview", Users], ["apps", "Apps & websites", AppWindow]] as const).map(([id, label, Icon]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => { setTab(id); setQuery(""); }} className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold ${tab === id ? "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300" : "text-dark-text3 hover:bg-dark-bg3"}`}><Icon size={13} />{label}</button>)}
          </div>
        </div>
          {/* Employee column hugs its content: centred in a wide column it left an empty strip on the left (tester BUG-197). */}
        {loading && !snapshot ? <CollectionSkeleton contentOnly name="Workfolio" /> : !snapshot ? <div className="p-12 text-center text-xs text-dark-text3">{error || "Workfolio data is unavailable. Use Refresh to try again."}</div> : tab === "team" ? <>
          <div className="overflow-x-auto"><ColorableTable id="WorkfolioCustomTemplatePage-1"><table className="w-full min-w-[760px] text-left text-xs"><thead className="border-b border-dark-border bg-dark-bg2 text-[10px] text-dark-text3"><tr><th className="w-px whitespace-nowrap px-3 py-2.5 tc-head-left"><button type="button" onClick={() => setSorting("name")} className="flex items-center gap-2 !ml-0">Employee {sortIcon("name")}</button></th>{METRICS.filter(metric => visibleTeamColumns.includes(metric.id)).map(metric => {
            const colOverride = columnOverrides[metric.label];
            return <th key={metric.id} className="px-2 py-2.5"><button type="button" onClick={() => setSorting(metric.id)} className="flex items-center gap-1.5 rounded-lg px-2 py-1 transition-colors" style={colOverride?.color ? { backgroundColor: `${colOverride.color}35`, border: `1px solid ${colOverride.color}70` } : undefined}>{colOverride?.emoji && <span className="inline-flex w-4 h-4 items-center justify-center shrink-0 text-xs leading-none select-none">{colOverride.emoji}</span>}<span>{metric.label}</span>{sortIcon(metric.id)}</button></th>;
          })}{visibleTeamColumns.includes("recordChecks") && (() => {
            const colOverride = columnOverrides["Record checks"];
            return <th className="px-2 py-2.5"><span className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1" style={colOverride?.color ? { backgroundColor: `${colOverride.color}35`, border: `1px solid ${colOverride.color}70` } : undefined}>{colOverride?.emoji && <span className="inline-flex w-4 h-4 items-center justify-center shrink-0 text-xs leading-none select-none">{colOverride.emoji}</span>}<span>Record checks</span></span></th>;
          })()}<th className="w-10" /></tr></thead><tbody className="divide-y divide-dark-border/50">{visibleRows.slice((activePage - 1) * 25, activePage * 25).map(({ employee, metrics, appCheckPending }) => {
            return <tr key={identity(employee)} className="hover:bg-dark-bg3/50 h-10"><td className="w-px whitespace-nowrap px-3 py-2"><button type="button" onClick={() => setSelected({ employee })} className="flex items-center gap-3 text-left !ml-0"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-indigo-500/10 text-[11px] font-bold text-indigo-600 dark:text-indigo-300">{employee.name.split(/\s+/).slice(0, 2).map(word => word[0]).join("")}</span><span><span className="block font-semibold text-dark-text">{employee.name}</span><span className="mt-0.5 block text-[10px] text-dark-text3">{employee.email || "Email unavailable"}</span></span></button></td>{METRICS.filter(metric => visibleTeamColumns.includes(metric.id)).map(metric => {
              const colOverride = columnOverrides[metric.label];
              return <td key={metric.id} className="px-2 py-2 tabular-nums"><div className="inline-flex flex-col rounded-md px-2 py-1" style={colOverride?.color ? { backgroundColor: `${colOverride.color}45`, border: `1px solid ${colOverride.color}80` } : undefined}><div className="flex items-center gap-1.5">{colOverride?.emoji && <span className="inline-flex w-5 h-5 items-center justify-center shrink-0 text-sm leading-none select-none">{colOverride.emoji}</span>}<span className={`block font-semibold ${metric.tone}`}>{formatDuration(metrics[metric.id])}</span></div>{!["tracked", "idle"].includes(metric.id) && <span className="mt-0.5 block text-[9px] text-dark-text3">{share(metrics[metric.id], metrics.appTotal)}</span>}{metric.id === "idle" && <span className="mt-0.5 block text-[9px] text-dark-text3">{metrics.partial ? "Idle share unknown (partial records)" : idleShareLabel(metrics.idle, metrics.tracked)}</span>}</div></td>;
            })}
              {visibleTeamColumns.includes("recordChecks") && (() => {
                const colOverride = columnOverrides["Record checks"];
                return <td className="px-2 py-2"><div className="inline-flex items-center gap-1.5 rounded-md px-2 py-1" style={colOverride?.color ? { backgroundColor: `${colOverride.color}45`, border: `1px solid ${colOverride.color}80` } : undefined}>{colOverride?.emoji && <span className="inline-flex w-5 h-5 items-center justify-center shrink-0 text-sm leading-none select-none">{colOverride.emoji}</span>}<button type="button" onClick={() => setSelected({ employee })} className={`rounded-md px-2 py-1 text-[10px] ${metrics.issues.length ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 font-semibold" : "text-dark-text3"}`}>{metrics.issues.length ? `${metrics.issues.length} data issue${metrics.issues.length === 1 ? "" : "s"}` : appCheckPending ? "App history not checked" : "No data issues found"}</button></div></td>;
              })()}<td className="pr-4"><button type="button" aria-label={`Open ${employee.name}`} onClick={() => setSelected({ employee })} className="rounded-md p-1.5 text-dark-text3 hover:bg-dark-bg3"><ChevronRight size={15} /></button></td></tr>;
          })}</tbody></table></ColorableTable>{!visibleRows.length && <div className="p-12 text-center text-xs text-dark-text3">No employees match this period and filter.</div>}</div>
          <ProductTablePagination page={activePage} totalPages={lastPage} pageSize={25} totalCount={visibleRows.length} noun="employees" onPageChange={setPage} />
        </> : <div>
          <div className="overflow-x-auto"><ColorableTable id="WorkfolioCustomTemplatePage-2"><table className="w-full min-w-[580px] text-left text-xs"><thead className="border-b border-dark-border bg-dark-bg2 text-[10px] text-dark-text3"><tr><th className="px-2 py-2.5">App / website</th><th className="px-2 py-2.5">Workfolio classification</th><th className="px-2 py-2.5">Recorded duration</th><th className="px-2 py-2.5">Employees</th></tr></thead><tbody className="divide-y divide-dark-border/50">{appUsages.map(usage => { const key = JSON.stringify([usage.app, usage.classification]); return <AppUsageRow key={key} pageId={pageId} usage={usage} expanded={expandedApp === key} onToggle={() => setExpandedApp(expandedApp === key ? "" : key)} onOpen={(employee, date) => setSelected({ employee, date, app: usage.app })} />; })}</tbody></table></ColorableTable>{!appUsages.length && <div className="p-12 text-center text-xs text-dark-text3">{appsLoading ? "Loading measured app durations…" : "No app records available for this period and filter. Missing history is not zero usage."}</div>}</div>
        </div>}
      </section>
      </div>
    </div>
    {selected && selectedEmployee && snapshot && <WorkfolioEmployeeDetail key={`${pageId}:${identity(selectedEmployee)}:${loadedRange.start}:${loadedRange.end}:${selected.date || ""}`} pageId={pageId} employee={selectedEmployee} startDate={loadedRange.start} endDate={loadedRange.end} initialDate={selected.date} datePreset={loadedPreset} dateLoading={loading} onDatePresetChange={id => { const next = id === "week" ? reportingWeek : presetRange(id, new Date(), reportingTimeZone); applyRange(next.start, next.end, id); }} reportingTimeZone={reportingTimeZone} canViewScreenshots={canViewScreenshots} rowPosition={selectedEmployeeIndex + 1} rowCount={employees.length} onPreviousRow={selectedEmployeeIndex > 0 ? () => setSelected(current => current ? { ...current, employee: employees[selectedEmployeeIndex - 1] } : current) : undefined} onNextRow={selectedEmployeeIndex >= 0 && selectedEmployeeIndex < employees.length - 1 ? () => setSelected(current => current ? { ...current, employee: employees[selectedEmployeeIndex + 1] } : current) : undefined} onClose={() => setSelected(null)} />}
  </div>;
}

function AppUsageRow({ pageId, usage, expanded, onToggle, onOpen }: { pageId: string; usage: AppUsage; expanded: boolean; onToggle: () => void; onOpen: (employee: WorkfolioEmployeeRecord, date: string) => void }) {
  const people = [...usage.people.values()].sort((a, b) => (b.minutes ?? -1) - (a.minutes ?? -1) || employeeLabel(a.employee).localeCompare(employeeLabel(b.employee)));
  const [showEmployees, setShowEmployees] = useState(false);
  const employeeAnchor = useRef<HTMLButtonElement>(null);
  const employeePanel = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const employeeListId = useId();
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const openEmployees = () => { clearTimeout(closeTimer.current); setShowEmployees(true); };
  const leaveEmployees = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      if (!employeeAnchor.current?.contains(document.activeElement) && !employeePanel.current?.contains(document.activeElement)) setShowEmployees(false);
    }, 150);
  };
  const blurEmployees = (event: FocusEvent<HTMLElement>) => {
    if (!employeeAnchor.current?.contains(event.relatedTarget) && !employeePanel.current?.contains(event.relatedTarget)) setShowEmployees(false);
  };
  const employeeNames = people.slice(0, 2).map(record => employeeLabel(record.employee)).join(", ");
  const openDetails = () => { setShowEmployees(false); if (!expanded) onToggle(); };
  return <><tr onClick={event => {
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea, [data-app-employees]")) return;
    openDetails();
  }} className="cursor-pointer hover:bg-dark-bg3/50 h-10">
    <td className="px-2 py-2"><button type="button" aria-label={`Open app usage for ${usage.app || "Unknown app"}`} aria-haspopup="dialog" aria-expanded={expanded} onClick={openDetails} className="flex items-center gap-2 font-semibold">{expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{usage.app || "Unknown app"}</button></td>
    <td className="px-2 py-2"><span className={`rounded-md px-2 py-1 text-[10px] ${usage.classification === "Productive" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : usage.classification === "Unproductive" ? "bg-rose-500/10 text-rose-700 dark:text-rose-300" : "bg-dark-bg3 text-dark-text3"}`}>{usage.classification}</span></td>
    <td className="px-2 py-2 font-semibold tabular-nums">{formatDuration(usage.minutes)}{usage.partial && <span className="mt-1 block text-[10px] font-normal text-amber-700 dark:text-amber-300">Incomplete duration · known records only</span>}</td>
    <td className="px-2 py-2"><span className="mb-1 block text-[10px] font-semibold text-dark-text3" aria-label={`${people.length} employees use ${usage.app}`}>{people.length} employee{people.length === 1 ? "" : "s"}</span><div data-app-employees className="inline-flex max-w-80" onMouseEnter={openEmployees} onMouseLeave={leaveEmployees} onBlur={blurEmployees}>
      {people.length > 2 ? <button ref={employeeAnchor} type="button" aria-label={`Show all ${people.length} employees for ${usage.app}: ${employeeNames}`} aria-expanded={showEmployees} aria-controls={showEmployees ? employeeListId : undefined} aria-describedby={showEmployees ? employeeListId : undefined} onFocus={openEmployees} onClick={openEmployees} onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); employeePanel.current?.querySelector<HTMLElement>('[role="region"]')?.focus(); } }} className="inline-flex items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <span>{employeeNames}</span><span className="shrink-0 rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">+{people.length - 2}</span>
      </button> : <span>{employeeNames || "No employees recorded"}</span>}
      {showEmployees && people.length > 2 && <AnchoredPopover anchorRef={employeeAnchor} panelRef={employeePanel} width={300} onClose={() => setShowEmployees(false)} className="rounded-lg border border-dark-border bg-dark-bg2 p-3 text-xs text-dark-text shadow-xl">
        <div id={employeeListId} role="region" aria-label={`All employees for ${usage.app}`} tabIndex={0} onMouseEnter={openEmployees} onMouseLeave={leaveEmployees} onFocus={openEmployees} onBlur={blurEmployees} className="max-h-60 overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <p className="mb-2 font-semibold">Employees ({people.length})</p><ul className="space-y-2">{people.map(record => <li key={identity(record.employee)} className="break-words"><span className="font-medium">{employeeLabel(record.employee)}</span>{record.employee.email && <span className="block text-[10px] text-dark-text3">{record.employee.email}</span>}</li>)}</ul>
        </div>
      </AnchoredPopover>}
    </div></td>
  </tr>{expanded && <WorkfolioRecordModal pageId={pageId} title={usage.app || "Unknown app"} rowId={`app:${usage.classification}:${usage.app}`} onClose={onToggle}>
    <div className="space-y-3 p-4"><p className="text-xs text-dark-text3">Recorded daily usage. Open a day to inspect app details and available captures.</p><div className="space-y-2">{people.map(record => <div key={identity(record.employee)} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg2 p-3"><div><strong className="text-xs">{employeeLabel(record.employee)}</strong><span className="ml-3 text-[11px] tabular-nums text-dark-text3">{formatDuration(record.minutes)}</span></div><div className="flex flex-wrap gap-1">{[...record.days].sort().map(date => <button key={date} type="button" onClick={() => { onToggle(); onOpen(record.employee, date); }} className="rounded-md bg-indigo-500/10 px-2 py-1 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">{date}</button>)}</div></div>)}</div></div>
  </WorkfolioRecordModal>}</>;
}
