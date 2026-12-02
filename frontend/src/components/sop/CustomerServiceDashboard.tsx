import { SopCellPreview } from "./SopCellPreview";
import "./sopTableDensity.css";
import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { useTeamSearch, teamMatchesSearch } from "../teamAutomationFilters";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { api, type SopTask } from '../../lib/api';
import { DepartmentTaskRows, TRACKER_TASK_COLUMNS } from './DepartmentTaskRows';
import { ColumnPill } from '../ColumnPill';
import RetailTrackingStatus, { type OosWorkStatus } from './RetailTrackingStatus';
import SopComplianceStatus from './SopComplianceStatus';
import type { SopCompliance } from '../../lib/returnsWorkspaceApi';
import {
  ChevronLeft, ChevronRight, RefreshCcw, XCircle, Calendar,
  Zap, Hand, Minus,
} from 'lucide-react';

/**
 * Customer Service Dashboard
 * -------------------------------------------------------------------------
 * The CEO's weekly customer-service tracker: one row per responsibility,
 * Monday -> Sunday + a weekly Total.
 *   - "data"     rows show an automatic number pulled from a real source.
 *   - "checkbox" rows show a manual tick per day (total = score out of 7).
 *   - "blank"    rows are intentionally empty (Order Cancellations).
 * Week navigator (< prev | next >) lets you walk through the month; past
 * weeks stay visible because the backend keeps history.
 */

interface DayCell {
  date: string;
  value: number | null;
  checked: boolean | null;
  people?: { name: string; count: number }[];
}
interface MetricRow {
  key: string;
  label: string;
  type: 'data' | 'checkbox' | 'blank';
  status: string; // live | pending | manual | blank
  work_status?: OosWorkStatus;
  compliance?: SopCompliance;
  note: string;
  department: string;
  days: DayCell[];
  total: number | null;
  people?: { name: string; count: number }[];
  spotChecker?: string;
  owner?: string;
  access?: string;
  videos?: string;
  frequency?: string;
  notes?: string;
}
interface WeekResponse {
  week_start: string;
  week_end: string;
  days: { date: string; weekday: string; short: string }[];
  department: string;
  metrics: MetricRow[];
}

interface Props {
  createdTasks?: import('../../types/customTasks').CustomTask[];
  canEdit: boolean;
  canOpenDetails?: boolean;
  canDeleteTasks?: boolean;
  finalApproval?: string;
  doer?: string;
  frequency?: string;
  refreshTrigger?: number;
  onLoadingChange?: (loading: boolean) => void;
  onLastUpdatedChange?: (value: Date | null) => void;
  hideHeaderControls?: boolean;
  hideDayChecklistColumns?: boolean;
  externalWeekStart?: string;
  onExternalWeekStartChange?: (value: string) => void;
  onOpenSopTask?: (task: SopTask) => void;
}

type TrackerMeta = {
  sheetRow: number;
  spotChecker: string;
  owner: string;
  access: string;
  videos: string;
  frequency: string;
  notes: string;
  priority: string;
};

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

// ── local date helpers (avoid UTC off-by-one from toISOString) ──────────────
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

// Mondays whose Thursday falls in the given month (the weeks that "belong" to it).
function mondaysOfMonth(year: number, monthIndex: number): string[] {
  const first = new Date(year, monthIndex, 1);
  let m = mondayOf(first);
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    const thu = new Date(m); thu.setDate(thu.getDate() + 3);
    if (thu.getFullYear() === year && thu.getMonth() === monthIndex) out.push(isoLocal(m));
    if (thu.getFullYear() > year || (thu.getFullYear() === year && thu.getMonth() > monthIndex)) break;
    m = new Date(m); m.setDate(m.getDate() + 7);
  }
  return out;
}

export function CustomerServiceDashboard({
  canEdit,
  canOpenDetails = true,
  canDeleteTasks = true,
  finalApproval = '',
  doer = '',
  frequency = '',
  refreshTrigger = 0,
  onLoadingChange,
  onLastUpdatedChange,
  hideHeaderControls = false,
  hideDayChecklistColumns = false,
  externalWeekStart,
  onExternalWeekStartChange,
  onOpenSopTask,
  createdTasks = [],
}: Props) {
  const { search: teamSearch } = useTeamSearch();
  const editAccessRef = useRef(canEdit);
  editAccessRef.current = canEdit;
  const [localWeekStart, setLocalWeekStart] = useState<string>(() => isoLocal(mondayOf(new Date())));
  const weekStart = externalWeekStart ?? localWeekStart;
  const setWeekStartValue = useCallback((value: string) => {
    if (onExternalWeekStartChange) onExternalWeekStartChange(value);
    else setLocalWeekStart(value);
  }, [onExternalWeekStartChange]);

  const [data, setData] = useState<WeekResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [updating, setUpdating] = useState<Set<string>>(new Set());
  const [drill, setDrill] = useState<{ day: string; loading: boolean; count: number; tickets: { id: number; subject: string; status_label: string; agent_name: string; created: string; resolved: string; closed: string }[] } | null>(null);

  const [meta, setMeta] = useState<Record<string, TrackerMeta>>({});
  const [freqCol, setFreqCol] = useState<number>(-1);
  const [priCol, setPriCol] = useState<number>(-1);
  const [freqOverride, setFreqOverride] = useState<Record<number, string>>({});
  const [priorityOverride, setPriorityOverride] = useState<Record<number, string>>({});
  const [taskPriorities, setTaskPriorities] = useState<Record<string, string>>({});
  const weekRequest = useRef(0);

  const handlePriorityChange = async (sheetRow: number, taskLabel: string, currentValue: string, newValue: string) => {
    if (!editAccessRef.current || newValue === currentValue) return;

    const targetCol = priCol >= 0 ? priCol : 8;
    const taskKey = taskLabel.trim().toLowerCase();

    setPriorityOverride(prev => ({ ...prev, [sheetRow]: newValue }));
    setTaskPriorities(prev => ({ ...prev, [taskKey]: newValue }));
    setUpdating(prev => new Set(prev).add(`pri-${sheetRow}`));

    try {
      await api.updateTdoSopTextCell({
        sheet_row: sheetRow,
        col_index: targetCol,
        value: newValue
      });
    } catch (err) {
      console.error('Failed to update priority:', err);
      setPriorityOverride(prev => ({ ...prev, [sheetRow]: currentValue }));
      alert('Failed to update priority');
    } finally {
      setUpdating(prev => {
        const next = new Set(prev);
        next.delete(`pri-${sheetRow}`);
        return next;
      });
    }
  };

  const openTickets = async (day: string) => {
    setDrill({ day, loading: true, count: 0, tickets: [] });
    try {
      const res = await api.getCsDashboardTickets(day);
      setDrill({ day, loading: false, count: res.count, tickets: res.tickets });
    } catch {
      setDrill({ day, loading: false, count: 0, tickets: [] });
    }
  };

  // Fetch task priorities once on mount
  useEffect(() => {
    api.getTdoSopPriorities()
      .then(res => setTaskPriorities(res.priorities || {}))
      .catch(() => { /* optional; table still works without priorities */ });
  }, []);


  const fetchWeek = useCallback(async () => {
    const request = ++weekRequest.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getCsDashboardWeek(weekStart, 'Customer Service');
      if (request !== weekRequest.current) return;
      setData(res);
      setLastUpdated(new Date());
    } catch (err: any) {
      if (request === weekRequest.current) setError(err?.message || 'Failed to load dashboard');
    } finally {
      if (request === weekRequest.current) setLoading(false);
    }
  }, [weekStart]);

  useEffect(() => { fetchWeek(); return () => { weekRequest.current++; }; }, [fetchWeek]);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void fetchWeek(); };
    window.addEventListener('sop_oos_tracking_updated', refresh);
    window.addEventListener('sop_returns_updated', refresh);
    const interval = window.setInterval(refresh, 60000);
    return () => { window.removeEventListener('sop_oos_tracking_updated', refresh); window.removeEventListener('sop_returns_updated', refresh); window.clearInterval(interval); };
  }, [fetchWeek]);

  useEffect(() => { onLoadingChange?.(loading); }, [loading, onLoadingChange]);
  useEffect(() => { onLastUpdatedChange?.(lastUpdated); }, [lastUpdated, onLastUpdatedChange]);
  useEffect(() => { if (refreshTrigger > 0) fetchWeek(); }, [refreshTrigger, fetchWeek]);

  // Merge in the original Responsibility-Tracker columns (Spot-Checker / Owner /
  // Access / Videos / Frequency / Notes) so we keep them alongside the new day metrics.
  useEffect(() => {
    const norm = (x: string) => (x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    api.getTdoSopSheet({ department: 'Customer Service' })
      .then(res => {
        const headers = res.headers || [];
        const findCol = (kw: string) => headers.findIndex(h => norm(h).includes(kw));
        const cTask = Math.max(0, findCol('task'));
        let cSpotChecker = headers.findIndex(h => norm(h).includes('spotchecker') || norm(h).includes('finalapproval') || norm(h) === 'owner');
        const cOwner = headers.findIndex(h => norm(h).includes('doers'));
        const cAccess = findCol('access');
        const cVideos = findCol('videos');
        const cFreq = findCol('frequency');
        setFreqCol(cFreq);
        const cNotes = findCol('notes');
        const cPri = findCol('priority');
        setPriCol(cPri);
        const map: Record<string, TrackerMeta> = {};
        (res.rows || []).forEach(r => {
          const key = norm(r.values[cTask] || '');
          if (!key) return;
          map[key] = {
            sheetRow: r.sheet_row,
            spotChecker: cSpotChecker >= 0 ? (r.values[cSpotChecker] || '') : '',
            owner: cOwner >= 0 ? (r.values[cOwner] || '') : '',
            access: cAccess >= 0 ? (r.values[cAccess] || '') : '',
            videos: cVideos >= 0 ? (r.values[cVideos] || '') : '',
            frequency: cFreq >= 0 ? (r.values[cFreq] || '') : '',
            notes: cNotes >= 0 ? (r.values[cNotes] || '') : '',
            priority: cPri >= 0 ? (r.values[cPri] || '') : '',
          };
        });
        setMeta(map);
      })
      .catch(() => { /* dashboard still works if tracker fetch fails */ });
  }, []);

  const metaFor = (m: MetricRow) => {
    const fromMetric = {
      sheetRow: 0, spotChecker: m.spotChecker || '', owner: m.owner || '', access: m.access || '', videos: m.videos || '',
      frequency: m.frequency || '', notes: m.notes || '',
    };
    const norm = (x: string) => (x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const fromSheet = meta[norm(m.label)] || { sheetRow: 0, spotChecker: '', owner: '', access: '', videos: '', frequency: '', notes: '', priority: '' };
    const sheetRow = fromSheet.sheetRow || fromMetric.sheetRow;
    const taskKey = norm(m.label);
    const resolvedPri = priorityOverride[sheetRow] || taskPriorities[taskKey] || fromSheet.priority || 'Medium';
    return {
      sheetRow,
      spotChecker: fromMetric.spotChecker || fromSheet.spotChecker,
      owner: fromMetric.owner || fromSheet.owner,
      access: fromMetric.access || fromSheet.access,
      videos: fromMetric.videos || fromSheet.videos,
      frequency: freqOverride[sheetRow] ?? (fromMetric.frequency || fromSheet.frequency),
      notes: fromMetric.notes || fromSheet.notes,
      priority: resolvedPri,
    };
  };

  const metricToSopTask = (m: MetricRow): SopTask => {
    const md = metaFor(m);
    const descriptionParts = [
      md.access ? `Access requirements:\n${md.access}` : '',
      md.videos ? `Videos:\n${md.videos}` : '',
      md.notes ? `Notes:\n${md.notes}` : '',
      m.note ? `Dashboard note:\n${m.note}` : '',
    ].filter(Boolean);

    return {
      sheet_row: md.sheetRow || 0,
      task: m.label,
      description: descriptionParts.join('\n\n') || 'No description in this Customer Service row.',
      owner: md.owner || md.spotChecker || 'Unassigned',
      spot_checker: md.spotChecker || '',
      often: md.frequency || 'Daily',
      length: '',
      daily: (md.frequency || 'Daily').toLowerCase().includes('daily'),
      priority: 'medium',
      status: { owner: null, status: 'open', done: false, done_at: null, done_by: null },
      subtasks: [],
      analytics: m.type === 'data' || m.type === 'checkbox' ? {
        mode: m.type === 'data' ? 'metric' : 'source_checklist',
        label: m.label,
        total: m.total ?? 0,
        ...(['retail_refunds', 'returns_exchanges'].includes(m.key) ? { sourceUnavailable: m.total === null } : {}),
        days: m.days.map((cell, index) => {
          const header = data?.days?.find(d => d.date === cell.date) || data?.days?.[index];
          return {
            key: header?.weekday?.slice(0, 3).toLowerCase() || `day-${index}`,
            label: (header?.weekday || '').slice(0, 3).toUpperCase() || ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'][index] || `D${index + 1}`,
            date: cell.date,
            dateLabel: header?.short || cell.date,
            value: cell.value ?? 0,
            checked: Boolean(cell.checked),
            people: cell.people || [],
          };
        }),
      } : undefined,
    } as SopTask & { analytics?: unknown };
  };

  const freqColor = (freq: string) => {
    const f = (freq || '').toLowerCase();
    if (f.includes('daily')) return 'bg-green-500/15 text-green-400 border-green-500/25';
    if (f.includes('week')) return 'bg-blue-500/15 text-blue-400 border-blue-500/25';
    if (f.includes('month')) return 'bg-purple-500/15 text-purple-400 border-purple-500/25';
    if (f.includes('need')) return 'bg-red-500/15 text-red-400 border-red-500/25';
    return 'bg-dark-bg3 text-dark-text2 border-dark-border';
  };

  const todayMonday = useMemo(() => isoLocal(mondayOf(new Date())), []);
  const isThisWeek = weekStart === todayMonday;

  const weekLabel = useMemo(() => {
    if (!data) return '';
    const s = new Date(data.week_start + 'T00:00:00');
    const e = new Date(data.week_end + 'T00:00:00');
    const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `${fmt(s)} – ${fmt(e)}, ${e.getFullYear()}`;
  }, [data]);

  // Relative week label the senior asked for: This Week / Last Week / N Weeks Ago
  const relLabel = useMemo(() => {
    const a = new Date(weekStart + 'T00:00:00').getTime();
    const b = new Date(todayMonday + 'T00:00:00').getTime();
    const off = Math.round((a - b) / (7 * 24 * 3600 * 1000));
    if (off === 0) return 'This Week';
    if (off === -1) return 'Last Week';
    if (off === 1) return 'Next Week';
    return off < 0 ? `${Math.abs(off)} Weeks Ago` : `In ${off} Weeks`;
  }, [weekStart, todayMonday]);

  // Month navigation ("slider"): jump months + scrub the weeks within a month.
  const anchorThu = useMemo(() => {
    const d = new Date(weekStart + 'T00:00:00'); d.setDate(d.getDate() + 3); return d;
  }, [weekStart]);
  const monthLabel = useMemo(
    () => anchorThu.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
    [anchorThu]
  );
  const monthWeeks = useMemo(
    () => mondaysOfMonth(anchorThu.getFullYear(), anchorThu.getMonth()),
    [anchorThu]
  );
  const shiftMonth = (delta: number) => {
    const d = new Date(anchorThu.getFullYear(), anchorThu.getMonth() + delta, 1);
    const weeks = mondaysOfMonth(d.getFullYear(), d.getMonth());
    if (weeks.length) setWeekStartValue(weeks[0]);
  };

  const toggleCheckbox = async (metricKey: string, day: string, current: boolean) => {
    if (!editAccessRef.current) return;
    const cellKey = `${metricKey}-${day}`;
    const next = !current;
    setUpdating(prev => new Set(prev).add(cellKey));

    // optimistic
    setData(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        metrics: prev.metrics.map(m => {
          if (m.key !== metricKey) return m;
          const days = m.days.map(d => d.date === day ? { ...d, checked: next } : d);
          const total = days.reduce((acc, d) => acc + (d.checked ? 1 : 0), 0);
          return { ...m, days, total };
        }),
      };
    });

    try {
      await api.updateCsDashboardCheckbox({ metric_key: metricKey, day, checked: next });
    } catch {
      // revert
      setData(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          metrics: prev.metrics.map(m => {
            if (m.key !== metricKey) return m;
            const days = m.days.map(d => d.date === day ? { ...d, checked: current } : d);
            const total = days.reduce((acc, d) => acc + (d.checked ? 1 : 0), 0);
            return { ...m, days, total };
          }),
        };
      });
      alert('Failed to save. Please try again.');
    } finally {
      setUpdating(prev => { const n = new Set(prev); n.delete(cellKey); return n; });
    }
  };

  const handleFrequencyChange = async (sheetRow: number, currentValue: string, newValue: string) => {
    if (!editAccessRef.current || sheetRow <= 0 || freqCol < 0 || newValue === currentValue) return;

    const cellKey = `freq-${sheetRow}`;
    setUpdating(prev => new Set(prev).add(cellKey));

    // Optimistic update
    setFreqOverride(prev => ({ ...prev, [sheetRow]: newValue }));

    try {
      await api.updateTdoSopTextCell({ sheet_row: sheetRow, col_index: freqCol, value: newValue });
    } catch (err) {
      console.error('Failed to update frequency:', err);
      // Revert on failure
      setFreqOverride(prev => ({ ...prev, [sheetRow]: currentValue }));
      alert('Failed to update frequency. Please try again.');
    } finally {
      setUpdating(prev => { const n = new Set(prev); n.delete(cellKey); return n; });
    }
  };

  const dayHeaders = data?.days ?? [];
  const visibleDayHeaders = hideDayChecklistColumns ? [] : dayHeaders;

  const displayMetrics = useMemo(() => {
    if (!data) return [];
    const norm = (value: string) => (value || '').trim().toLowerCase();
    return data.metrics.filter((m) => {
      const md = metaFor(m);
      if (!teamMatchesSearch(teamSearch, m.label, m.key, md.owner, md.spotChecker, md.frequency)) return false;
      if (finalApproval && !norm(md.spotChecker).includes(norm(finalApproval))) return false;
      if (doer && !norm(md.owner).includes(norm(doer))) return false;
      if (frequency && norm(md.frequency) !== norm(frequency)) return false;
      return true;
    });
  }, [data, meta, freqOverride, finalApproval, doer, frequency, teamSearch]);

  // Grand totals (data metrics only) for the footer chip
  const grandDataTotal = useMemo(() => {
    return displayMetrics
      .filter(m => m.type === 'data')
      .reduce((acc, m) => acc + (m.total ?? 0), 0);
  }, [displayMetrics]);

  const typeBadge = (m: MetricRow) => {
    if (m.type === 'data') {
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
    if (m.type === 'checkbox') {
      return (
        <span title="Manual — tick each day" className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-semibold border bg-dark-accent text-white border-dark-accent">
          <Hand size={9} /> MANUAL
        </span>
      );
    }
    return (
      <span title="Intentionally blank" className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-semibold border bg-dark-bg3 text-dark-text3 border-dark-border2">
        <Minus size={9} /> BLANK
      </span>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 pt-4">
      {/* Controls row: week navigator + department pills */}
      {!hideHeaderControls && (
      <div className="flex flex-wrap items-center justify-end gap-2 mb-3 shrink-0">
        {/* Week toggle: This Week / Previous Week (next to Refresh) */}
        <div className="flex items-center rounded-lg border border-dark-border overflow-hidden">
          <button
            onClick={() => setWeekStartValue(todayMonday)}
            className={`px-3.5 py-2 text-xs font-medium transition-colors ${weekStart === todayMonday ? 'bg-dark-accent text-white' : 'bg-dark-bg2 text-dark-text3 hover:text-dark-text2'}`}
          >
            This Week
          </button>
          <button
            onClick={() => setWeekStartValue(addDays(todayMonday, -7))}
            className={`px-3.5 py-2 text-xs font-medium border-l border-dark-border transition-colors ${weekStart === addDays(todayMonday, -7) ? 'bg-dark-accent text-white' : 'bg-dark-bg2 text-dark-text3 hover:text-dark-text2'}`}
          >
            Previous Week
          </button>
        </div>

        {lastUpdated && (
          <span className="text-[10px] text-dark-text3">
            Updated {lastUpdated.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
        <button onClick={fetchWeek} disabled={loading} className="btn-primary disabled:opacity-50" title="Refresh" aria-busy={loading}>
          <RefreshCcw size={11} className={''} />
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>
      )}





      {/* ── Body ── */}
      {<PageLoadingBoundary loading={!!(loading && !data && createdTasks.length === 0)} skeleton={<BodySkeleton name="Customer Service Dashboard" kind="table" labels={["Task / Responsibility","Spot-Checker","Owner","Access Requirements","Videos","Frequency","Notes","Priority","Total"]} rows={4} />}>{loading && !data && createdTasks.length === 0 ? null : error && !data && createdTasks.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <XCircle className="w-12 h-12 text-red-500 mb-4" />
          <h3 className="text-lg font-medium text-dark-text mb-2">Error Loading Dashboard</h3>
          <p className="text-dark-text2 mb-6">{error}</p>
          <button onClick={fetchWeek} className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors">
            Try Again
          </button>
        </div>
      ) : (!data || displayMetrics.length === 0) && createdTasks.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <Calendar className="w-12 h-12 text-dark-text3 mb-4" />
          <h3 className="text-lg font-medium text-dark-text mb-2">No metrics for this department yet</h3>
          <p className="text-dark-text2">Customer Service metrics are configured. Other departments can be added later.</p>
        </div>
      ) : (
        <div className="card p-0 overflow-hidden flex flex-col h-full bg-dark-bg2 border border-dark-border rounded-xl shadow-lg shadow-black/20">
          {error && <div role="alert" className="border-b border-amber-500/20 bg-amber-500/5 px-4 py-2 text-xs text-dark-text2">The Customer Service sheet could not be refreshed. {error} <button onClick={fetchWeek} className="ml-2 text-dark-accent underline">Retry</button></div>}
          <div className="flex-1 overflow-auto custom-scrollbar relative">
            <ColorableTable id="CustomerServiceDashboard-1"><table className="text-xs text-left border-collapse w-full">
              <thead className="text-[10px] text-dark-text3 uppercase tracking-wide bg-dark-bg2 sticky top-0 z-40 border-b-2 border-dark-border2">
                <tr>
                  <th data-sop-align="start" className="px-2 py-2.5 font-semibold text-left sticky left-0 bg-dark-bg2 z-50 border-r border-dark-border min-w-[300px]">
                    Task / Responsibility
                  </th>
                  <th data-sop-align="start" className="px-2 py-2.5 font-semibold text-left border-r border-dark-border min-w-[150px]">Spot-Checker</th>
                  <th data-sop-align="start" className="px-2 py-2.5 font-semibold text-left border-r border-dark-border min-w-[160px]">Owner</th>
                  <th data-sop-align="start" className="px-2 py-2.5 font-semibold text-left border-r border-dark-border min-w-[230px]">Access Requirements</th>
                  <th className="px-2 py-2.5 font-semibold text-center border-r border-dark-border min-w-[90px]">Videos</th>
                  <th className="px-2 py-2.5 font-semibold text-left border-r border-dark-border min-w-[150px]">Frequency</th>
                  <th data-sop-align="start" className="px-2 py-2.5 font-semibold text-left border-r border-dark-border min-w-[280px]">Notes</th>
                  <th className="px-2 py-2.5 font-semibold text-left border-r border-dark-border min-w-[100px]">Priority</th>
                  <th className="px-2 py-2.5 text-center border-r border-dark-border min-w-[130px]"><ColumnPill label="Status" tone="slate" size="sm" /></th>
                  {visibleDayHeaders.map(d => (
                    <th key={d.date} className="px-2 py-2.5 font-semibold text-center whitespace-nowrap border-r border-dark-border min-w-[116px]">
                      <div className="text-dark-text2 leading-tight">{d.weekday.slice(0, 3)}</div>
                      <div className="text-[9px] font-normal normal-case text-dark-text3 leading-tight mt-0.5">{d.short}</div>
                    </th>
                  ))}
                  {!hideDayChecklistColumns && <th className="px-2 py-2.5 font-semibold text-center whitespace-nowrap bg-dark-bg2 min-w-[96px]">
                    Total
                  </th>}
                </tr>
              </thead>
              <tbody>
                <DepartmentTaskRows
                  tasks={createdTasks}
                  columns={TRACKER_TASK_COLUMNS}
                  trailingColumns={hideDayChecklistColumns ? 1 : visibleDayHeaders.length + 2}
                  departmentName="Customer Service"
                  canEdit={canEdit} canOpenDetails={canOpenDetails} canDelete={canDeleteTasks}
                  onUpdateTask={async (taskId, patch) => {
                    if (!editAccessRef.current) return;
                    await api.customTasks.update(taskId, patch);
                    window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
                  }}
                />
                {loading && (
                  <tr>
                    <td
                      colSpan={hideDayChecklistColumns ? 9 : 9 + visibleDayHeaders.length + 1}
                      className="px-4 py-8 text-center bg-dark-bg3/10 border-b border-dark-border"
                    >
                      <BodySkeleton name="existing sheet tasks" kind="table" labels={["Task / Responsibility","Spot-Checker","Owner","Priority","Total"]} rows={3} />
                    </td>
                  </tr>
                )}
                {displayMetrics.map(m => (
                  <tr key={m.key} className="group hover:bg-dark-bg3/50 border-b border-dark-border/50 transition-colors h-10">
                    {/* Metric label + type badge */}
                    <td data-sop-align="start" className="px-2 py-2 align-top sticky left-0 bg-dark-bg2 group-hover:bg-dark-bg3 z-20 transition-colors border-r border-dark-border/50">
                      <div className="sop-task-cell">
                        {onOpenSopTask && canOpenDetails ? (
                          <button
                            type="button"
                            onClick={(event) => { event.stopPropagation(); onOpenSopTask(metricToSopTask(m)); }}
                            className="font-medium text-dark-text break-words text-left transition-colors hover:text-indigo-400"
                            title={m.note || m.label}
                          >
                            {m.label}
                          </button>
                        ) : (
                          <span className="font-medium text-dark-text break-words" title={m.note}>{m.label}</span>
                        )}
                        {typeBadge(m)}
                      </div>
                    </td>

                    {/* Original Responsibility-Tracker columns (kept alongside day metrics) */}
                    {(() => { const md = metaFor(m); return (
                      <>
                        <td data-sop-align="start" className="px-2 py-2 align-top border-r border-dark-border/50">
                          {md.spotChecker ? (
                            <div className="sop-person-cell">
                              <div className="w-6 h-6 shrink-0 rounded-full bg-indigo-500/20 flex items-center justify-center text-indigo-300 text-[10px] font-bold">{md.spotChecker.trim().charAt(0).toUpperCase()}</div>
                              <span className="text-dark-text2 break-words">{md.spotChecker}</span>
                            </div>
                          ) : null}
                        </td>
                        <td data-sop-align="start" className="px-2 py-2 align-top border-r border-dark-border/50">
                          {md.owner ? (
                            <div className="min-w-0 truncate text-dark-text2" title={md.owner}>
                              {md.owner
                                .split(/[,\n;]|\sand\s/)
                                .map((name) => name.trim())
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          ) : null}
                        </td>
                        <td data-sop-align="start" className="px-2 py-2 align-top text-dark-text3 border-r border-dark-border/50"><SopCellPreview value={md.access} list /></td>
                        <td className="px-2 py-2 align-top text-center border-r border-dark-border/50">{md.videos ? (<a href={md.videos} target="_blank" rel="noreferrer" className="text-indigo-400 hover:text-indigo-300 underline">Watch</a>) : null}</td>
                        <td className="px-2 py-2 align-top border-r border-dark-border/50">
                          {canEdit && md.sheetRow > 0 && freqCol >= 0 ? (
                            <FreqDropdown
                              value={md.frequency || ''}
                              options={FREQUENCY_OPTIONS}
                              getColor={freqColor}
                              busy={updating.has(`freq-${md.sheetRow}`)}
                              onSave={(val) => handleFrequencyChange(md.sheetRow, md.frequency || '', val)}
                            />
                          ) : (
                            md.frequency ? (
                              <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none whitespace-nowrap ${freqColor(md.frequency)}`}>{md.frequency}</span>
                            ) : null
                          )}
                        </td>
                        <td data-sop-align="start" className="px-2 py-2 align-top text-dark-text3 border-r border-dark-border/50"><SopCellPreview value={md.notes} /></td>
                        <td className="px-2 py-2 align-top border-r border-dark-border/50">
                          {canEdit && md.sheetRow > 0 ? (
                            <PriorityDropdown
                              value={md.priority || 'Medium'}
                              options={PRIORITY_OPTIONS}
                              getColor={getPriorityColor}
                              busy={updating.has(`pri-${md.sheetRow}`)}
                              onSave={(val) => handlePriorityChange(md.sheetRow, m.label, md.priority || 'Medium', val)}
                            />
                          ) : (
                            <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide leading-none whitespace-nowrap ${getPriorityColor(md.priority || 'Medium')}`}>
                              {md.priority || 'Medium'}
                            </span>
                          )}
                        </td>
                      </>
                    ); })()}

                    {/* Day cells */}
                    <td className="px-2 py-2 text-center align-top border-r border-dark-border/50">
                      {m.compliance ? <SopComplianceStatus compliance={m.compliance} /> : m.work_status ? <RetailTrackingStatus status={m.work_status} /> : <span className="text-dark-text3">--</span>}
                    </td>
                    {!hideDayChecklistColumns && m.days.map(cell => {
                      const cellKey = `${m.key}-${cell.date}`;
                      const busy = updating.has(cellKey);
                      if (m.type === 'data') {
                        const v = cell.value ?? 0;
                        const ppl = cell.people ?? [];
                        return (
                          <td key={cell.date} className="px-2 py-2 align-top border-r border-dark-border/50">
                            <div className="flex flex-col items-center gap-1.5">
                              {m.key === 'freshdesk_emails' && v > 0 ? (
                                <button
                                  onClick={() => openTickets(cell.date)}
                                  title="Click to see the tickets behind this number"
                                  className="text-[15px] font-bold tabular-nums leading-none text-dark-text underline decoration-dotted decoration-dark-text3/60 underline-offset-4 hover:text-indigo-300 cursor-pointer"
                                >{v}</button>
                              ) : (
                                <span className={`text-[15px] font-bold tabular-nums leading-none ${v > 0 ? 'text-dark-text' : 'text-dark-text3/50'}`}>{['retail_refunds', 'out_of_stock', 'returns_exchanges'].includes(m.key) && cell.value === null ? '--' : v}</span>
                              )}
                              {ppl.length > 0 && (
                                <div className="w-full flex flex-col gap-1">
                                  {ppl.map(p => (
                                    <div
                                      key={p.name}
                                      title={`${p.name}: ${p.count}`}
                                      className="flex items-center justify-between gap-1.5 rounded-md bg-indigo-500/10 border border-indigo-500/20 pl-2 pr-1 py-[3px]"
                                    >
                                      <span className="text-[10.5px] leading-none text-indigo-200/90 capitalize truncate">{p.name}</span>
                                      <span className="text-[10.5px] leading-none font-bold text-indigo-50 tabular-nums bg-indigo-500/30 rounded px-1.5 py-[3px] min-w-[18px] text-center">{p.count}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </td>
                        );
                      }
                      if (m.type === 'checkbox') {
                        return (
                          <td key={cell.date} className="p-0 align-middle border-r border-dark-border/50">
                            <div className="flex justify-center items-center w-full py-5">
                              <input
                                type="checkbox"
                                checked={!!cell.checked}
                                disabled={!canEdit || busy}
                                onChange={() => toggleCheckbox(m.key, cell.date, !!cell.checked)}
                                className={`w-[16px] h-[16px] rounded border-dark-border2 bg-dark-bg accent-indigo-500 ${canEdit && !busy ? 'cursor-pointer' : 'cursor-default'} ${busy ? 'opacity-50' : ''}`}
                              />
                            </div>
                          </td>
                        );
                      }
                      // blank
                      return (
                        <td key={cell.date} className="px-2 py-2 text-center border-r border-dark-border/50 text-dark-text3">
                          <span className="opacity-40">—</span>
                        </td>
                      );
                    })}

                    {/* Total */}
                    {!hideDayChecklistColumns && <td className="px-2 py-2 text-center bg-dark-bg2/60 group-hover:bg-dark-bg3/60">
                      {m.type === 'blank' ? (
                        <span className="text-dark-text3 opacity-40">—</span>
                      ) : m.type === 'checkbox' ? (
                        <span className="text-indigo-300 font-semibold">{m.total}<span className="text-dark-text3 font-normal">/{dayHeaders.length}</span></span>
                      ) : (
                        <span className={`font-bold ${(m.total ?? 0) > 0 ? 'text-emerald-400' : 'text-dark-text3'}`}>{['retail_refunds', 'out_of_stock', 'returns_exchanges'].includes(m.key) && m.total === null ? '--' : m.total}</span>
                      )}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t border-dark-border bg-dark-bg2 shrink-0 text-[11px] text-dark-text3">
            <div className="flex items-center gap-3">
              <span><span className="font-medium text-dark-text">{displayMetrics.length + createdTasks.length}</span> responsibilities</span>
              <span className="text-dark-border2">|</span>
              <span className="inline-flex items-center gap-1"><Zap size={10} className="text-emerald-400" /> {grandDataTotal} auto-counted this week</span>
            </div>
            <span className="inline-flex items-center gap-1"><Zap size={10} /> Live from Freshdesk / Shopify / Redo · manual ticks saved</span>
          </div>
        </div>
      )}</PageLoadingBoundary>}

      {drill && (
        <div className="tdo-dialog-scrim fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={() => setDrill(null)}>
          <div className="bg-dark-bg2 border border-dark-border rounded-xl shadow-2xl w-full max-w-2xl max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-dark-border">
              <div>
                <h3 className="text-sm font-semibold text-dark-text">Tickets resolved / closed on {drill.day}</h3>
                <p className="text-[11px] text-dark-text3">These add up to the FreshDesk number for that day.</p>
              </div>
              <button onClick={() => setDrill(null)} className="text-dark-text3 hover:text-dark-text p-1" title="Close"><XCircle size={18} /></button>
            </div>
            <div className="flex-1 overflow-auto custom-scrollbar p-3">
              {<PageLoadingBoundary compact loading={!!(drill.loading)} skeleton={<BodySkeleton name="Customer Service Dashboard" kind="table" labels={["Ticket","Subject","Status","Created","Resolved/Closed"]} rows={4} />}>{drill.loading ? null : drill.tickets.length === 0 ? (
                <p className="text-dark-text3 text-sm text-center py-8">No tickets found for this day.</p>
              ) : (
                <ColorableTable id="CustomerServiceDashboard-2"><table className="w-full text-xs">
                  <thead className="text-[10px] uppercase text-dark-text3 border-b border-dark-border">
                    <tr>
                      <th className="text-left py-2.5 px-2">Ticket</th>
                      <th className="text-left py-2.5 px-2">Subject</th>
                      <th className="text-left py-2.5 px-2">Status</th>
                      <th className="text-left py-2.5 px-2">Created</th>
                      <th className="text-left py-2.5 px-2">Resolved/Closed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drill.tickets.map(t => (
                      <tr key={t.id} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
                        <td className="py-2 px-2 font-mono text-indigo-300 whitespace-nowrap">#{t.id}</td>
                        <td className="py-2 px-2 text-dark-text2 max-w-[220px] truncate" title={t.subject}>{t.subject}</td>
                        <td className="py-2 px-2 whitespace-nowrap"><span className="text-emerald-400">{t.status_label}</span></td>
                        <td className="py-2 px-2 text-dark-text3 whitespace-nowrap">{t.created}</td>
                        <td className="py-2 px-2 text-dark-text2 whitespace-nowrap">{t.closed || t.resolved}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></ColorableTable>
              )}</PageLoadingBoundary>}
            </div>
            <div className="px-4 py-2.5 border-t border-dark-border text-[11px] text-dark-text3">
              <span className="font-medium text-dark-text">{drill.count}</span> ticket{drill.count === 1 ? '' : 's'} — verify any of these in FreshDesk by its number.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default CustomerServiceDashboard;
