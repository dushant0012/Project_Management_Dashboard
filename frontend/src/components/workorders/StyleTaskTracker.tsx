import { ColumnVisibilityMenu } from "../table/ColumnVisibilityMenu";
import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { api } from "../../lib/api";
import { Clock, User, MessageSquare, RefreshCw, ChevronRight, Package, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import type { WorkOrderOut, SubtaskOut, AdminUserOut, WorkOrderUpdatePayload, SubtaskUpdate } from "../../types/workOrders";
import { useTheme } from "../../context/ThemeContext";
import TaskDurationSelect, { formatTaskDuration } from "./TaskDurationSelect";
import { WOPriorityPicker, SubtaskDatePicker } from "./WOSelectors";

interface StyleTaskTrackerProps {
  styleNumber: string;
  onSelectWorkOrder?: (id: number) => void;
  version?: number;
  onUpdated?: () => void;
  hideHeader?: boolean;
  canEdit?: boolean;
}

function useTrackerWriteScope(canEdit: boolean, source: string) {
  const sourceScope = useMemo(() => ({}), [source]);
  const writeScope = useMemo(() => ({ sourceScope, canEdit }), [sourceScope, canEdit]);
  const liveScopeRef = useRef(writeScope);
  liveScopeRef.current = writeScope;
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const beginWrite = () => () => mountedRef.current && liveScopeRef.current === writeScope && writeScope.canEdit;
  const canRead = useCallback(() => mountedRef.current && liveScopeRef.current.sourceScope === sourceScope, [sourceScope]);
  return { beginWrite, canRead, writeScope };
}

function DurationSummaryChip({ minutes, isLight, label = "Plan" }: { minutes: number; isLight: boolean; label?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
      isLight ? "border-slate-200 bg-slate-100 text-slate-700" : "border-indigo-500/25 bg-indigo-500/10 text-indigo-200"
    }`}>
      <Clock size={10} className="text-indigo-400" />
      <span>{label}: {formatTaskDuration(minutes)}</span>
    </span>
  );
}

function ReadOnlyTimeChip({ minutes, isLight }: { minutes?: number | null; isLight: boolean }) {
  return (
    <span
      className={`inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[10px] font-semibold ${
        isLight ? "border-slate-300 bg-slate-50 text-slate-800" : "border-indigo-500/30 bg-indigo-500/10 text-indigo-100"
      }`}
      title={`Plan: ${formatTaskDuration(minutes)}`}
    >
      <Clock size={10} className="shrink-0 text-indigo-400" />
      <span>{formatTaskDuration(minutes)}</span>
    </span>
  );
}

function formatTakenDuration(minutes?: number | null) {
  return Number(minutes || 0) > 0 ? formatTaskDuration(minutes) : "-";
}

function progressForTask(task: { amount_done?: number | null; amount_target?: number | null; progress_percent?: number | null }) {
  const target = Number(task.amount_target || 0);
  const done = Number(task.amount_done || 0);
  if (target > 0) return Math.max(0, Math.min(100, Math.round((done / target) * 100)));
  return Math.max(0, Math.min(100, Math.round(Number(task.progress_percent || 0))));
}

function amountText(task: { amount_done?: number | null; amount_target?: number | null; amount_unit?: string | null }) {
  const done = Number(task.amount_done || 0);
  const target = Number(task.amount_target || 0);
  const unit = task.amount_unit || "units";
  return target > 0 ? `${done}/${target} ${unit}` : `${done} ${unit}`;
}
function toDateInputValue(dateStr?: string | null) {
  if (!dateStr) return null;
  const raw = String(dateStr);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toISOString().slice(0, 10);
}

function hoursInputValue(minutes?: number | null) {
  const value = Number(minutes || 0);
  if (value <= 0) return "";
  const hours = value / 60;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/, "");
}

function hoursToMinutes(value: string) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 60) : 0;
}

function TakenTimeInput({ value, onCommit, disabled = false, isLight }: { value?: number | null; onCommit: (minutes: number) => void; disabled?: boolean; isLight: boolean }) {
  const [draft, setDraft] = useState(() => hoursInputValue(value));

  useEffect(() => {
    setDraft(hoursInputValue(value));
  }, [value]);

  const commit = () => {
    const nextMinutes = hoursToMinutes(draft);
    if (nextMinutes !== Number(value || 0)) onCommit(nextMinutes);
  };

  return (
    <label
      className={`inline-flex h-6 w-[76px] items-center gap-1 rounded-md border px-1.5 text-[10px] font-bold ${
        isLight ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
      } ${disabled ? "opacity-50" : ""}`}
      title="Taken time in hours"
      onClick={event => event.stopPropagation()}
    >
      <Clock size={10} className="shrink-0 text-emerald-400" />
      <input
        type="number"
        min="0"
        step="0.1"
        value={draft}
        disabled={disabled}
        onChange={event => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") setDraft(hoursInputValue(value));
        }}
        className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-inherit outline-none focus:ring-0 disabled:cursor-not-allowed"
        placeholder="-"
      />
      <span className="shrink-0">h</span>
    </label>
  );
}

function targetInputValue(value?: number | null) {
  const numeric = Number(value || 0);
  if (numeric <= 0) return "";
  return Number.isInteger(numeric) ? String(numeric) : String(numeric);
}

function TargetCountInput({
  value,
  unit,
  onCommit,
  disabled = false,
  isLight,
}: {
  value?: number | null;
  unit?: string | null;
  onCommit: (target: number, unit: string) => void;
  disabled?: boolean;
  isLight: boolean;
}) {
  const normalizedUnit = unit || "units";
  const [targetDraft, setTargetDraft] = useState(() => targetInputValue(value));
  const [unitDraft, setUnitDraft] = useState(() => normalizedUnit);

  useEffect(() => {
    setTargetDraft(targetInputValue(value));
  }, [value]);

  useEffect(() => {
    setUnitDraft(normalizedUnit);
  }, [normalizedUnit]);

  const resetDrafts = () => {
    setTargetDraft(targetInputValue(value));
    setUnitDraft(normalizedUnit);
  };

  const commit = () => {
    const parsed = Number(targetDraft);
    const nextTarget = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    const nextUnit = unitDraft.trim() || "units";
    if (nextTarget !== Number(value || 0) || nextUnit !== normalizedUnit) onCommit(nextTarget, nextUnit);
    setUnitDraft(nextUnit);
  };

  return (
    <label
      className={`inline-flex h-7 w-[128px] items-center gap-1 rounded-md border px-2 text-[10px] font-bold ${
        isLight ? "border-slate-300 bg-white text-slate-800 focus-within:border-indigo-400" : "border-dark-border bg-dark-bg text-dark-text2 focus-within:border-indigo-500/60"
      } ${disabled ? "opacity-50" : ""}`}
      title="Target count and unit"
      onClick={event => event.stopPropagation()}
    >
      <input
        type="number"
        min="0"
        step="1"
        value={targetDraft}
        disabled={disabled}
        onChange={event => setTargetDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") resetDrafts();
        }}
        className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-inherit outline-none focus:ring-0 disabled:cursor-not-allowed"
        placeholder="Target"
      />
      <input
        type="text"
        value={unitDraft}
        disabled={disabled}
        onChange={event => setUnitDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") resetDrafts();
        }}
        className={`h-full w-[44px] shrink-0 border-0 bg-transparent p-0 text-right outline-none focus:ring-0 disabled:cursor-not-allowed ${isLight ? "text-slate-500" : "text-dark-text3"}`}
        placeholder="units"
      />
    </label>
  );
}
function DoneCountInput({
  value,
  onCommit,
  disabled = false,
  isLight,
}: {
  value?: number | null;
  onCommit: (done: number) => void;
  disabled?: boolean;
  isLight: boolean;
}) {
  const [draft, setDraft] = useState(() => formatMetricCount(value || 0));

  useEffect(() => {
    setDraft(formatMetricCount(value || 0));
  }, [value]);

  const commit = () => {
    const parsed = Number(draft);
    const nextDone = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    if (nextDone !== Number(value || 0)) onCommit(nextDone);
  };

  return (
    <label
      className={`inline-flex h-7 w-[64px] items-center rounded-md border px-2 text-[10px] font-bold ${
        isLight ? "border-emerald-200 bg-emerald-50 text-emerald-700 focus-within:border-emerald-400" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200 focus-within:border-emerald-400/70"
      } ${disabled ? "opacity-50" : ""}`}
      title="Done count"
      onClick={event => event.stopPropagation()}
    >
      <input
        type="number"
        min="0"
        step="1"
        value={draft}
        disabled={disabled}
        onChange={event => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") setDraft(formatMetricCount(value || 0));
        }}
        className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-center text-inherit outline-none focus:ring-0 disabled:cursor-not-allowed"
      />
    </label>
  );
}

function targetProgressMetric(task: { amount_done?: number | null; amount_target?: number | null; amount_unit?: string | null; progress_percent?: number | null }) {
  const target = Number(task.amount_target || 0);
  const done = Number(task.amount_done || 0);
  const unit = task.amount_unit || "units";
  const hasTarget = target > 0;
  if (hasTarget) {
    const pending = Math.max(target - done, 0);
    return { percent: progressForTask(task), done, target, pending, unit, hasTarget };
  }
  return { percent: 0, done, target: 0, pending: 0, unit, hasTarget };
}

function subtaskProgressMetric(doneCount: number, totalCount: number) {
  const done = Number(doneCount || 0);
  const total = Number(totalCount || 0);
  const pending = Math.max(total - done, 0);
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  return { percent, done, total, pending };
}

function formatMetricCount(value?: number | null) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric)) return "0";
  return Number.isInteger(numeric) ? String(numeric) : numeric.toFixed(2).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}

function ProgressHoverBadge({
  label,
  percent,
  done,
  target,
  pending,
  unit,
  variant,
  isLight,
}: {
  label: string;
  percent: number;
  done: number;
  target: number;
  pending: number;
  unit: string;
  variant: "target" | "subtask";
  isLight: boolean;
}) {
  const isTarget = variant === "target";
  const badgeClass = isTarget
    ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
    : "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200";
  const barClass = isTarget ? "from-emerald-500 to-cyan-400" : "from-indigo-500 to-cyan-400";
  const tooltipClass = isLight
    ? "border-slate-200 bg-white text-slate-700 shadow-xl shadow-slate-200/80"
    : "border-dark-border bg-dark-bg text-dark-text2 shadow-xl shadow-black/40";

  return (
    <span className="group/progress relative inline-flex" tabIndex={0}>
      <span className={`inline-flex h-6 min-w-10 items-center justify-center rounded-md border px-2 text-[10px] font-black ${badgeClass}`}>
        {percent}%
      </span>
      <span className={`pointer-events-none absolute left-0 top-full z-50 mt-1 hidden w-[190px] rounded-lg border p-2 text-[10px] font-semibold group-hover/progress:block group-focus/progress:block ${tooltipClass}`}>
        <span className="mb-1 flex items-center justify-between gap-2">
          <span className="font-black">{label} Progress</span>
          <span className={isTarget ? "text-emerald-500" : "text-indigo-500"}>{percent}%</span>
        </span>
        <span className={`block h-1.5 overflow-hidden rounded-full ${isLight ? "bg-slate-200" : "bg-white/10"}`}>
          <span className={`block h-full rounded-full bg-gradient-to-r ${barClass}`} style={{ width: `${percent}%` }} />
        </span>
        <span className="mt-1.5 grid grid-cols-3 gap-1">
          <span className="rounded bg-emerald-500/10 px-1 py-0.5 text-emerald-500">Done {formatMetricCount(done)}</span>
          <span className="rounded bg-slate-500/10 px-1 py-0.5">Target {formatMetricCount(target)} {unit}</span>
          <span className="rounded bg-amber-500/10 px-1 py-0.5 text-amber-500">Pending {formatMetricCount(pending)}</span>
        </span>
      </span>
    </span>
  );
}

export default function StyleTaskTracker({ styleNumber, onSelectWorkOrder, version, onUpdated, hideHeader = false, canEdit = true }: StyleTaskTrackerProps) {
  const { beginWrite, canRead } = useTrackerWriteScope(canEdit, styleNumber);
  const { theme } = useTheme();
  const isLight = theme === "light";

  const [workOrders, setWorkOrders] = useState<WorkOrderOut[]>([]);
  const [subtasksMap, setSubtasksMap] = useState<Record<number, SubtaskOut[]>>({});
  const [allUsers, setAllUsers] = useState<AdminUserOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => { setRefreshing(false); }, [canEdit]);
  const [openWorkOrders, setOpenWorkOrders] = useState<Record<number, boolean>>({});

  const workOrderMatchesStyle = useCallback((workOrder: any, styleNum: string) => {
    if (!styleNum) return false;
    const normalizedStyle = styleNum.toLowerCase().trim();
    if (workOrder.imported_from && workOrder.imported_from.toLowerCase() === normalizedStyle) {
      return true;
    }
    const candidates = [
      workOrder.sku,
      workOrder.title,
      workOrder.description,
    ].filter(Boolean).map(value => String(value).toLowerCase());
    return candidates.some(value => value === normalizedStyle || value.includes(normalizedStyle));
  }, []);

  const loadData = useCallback(async (isRefresh = false, canContinue: () => boolean = () => true) => {
    const canLoad = () => canRead() && canContinue();
    if (!canLoad()) return;
    if (isRefresh) setRefreshing(true);
    else setLoading(true);

    try {
      // 1. Fetch work orders
      const allWo = await api.workOrders.list({});
      if (!canLoad()) return;
      const matchedWo = (allWo || []).filter((w: any) =>
        workOrderMatchesStyle(w, styleNumber) ||
        (w.assigned_styles && w.assigned_styles.some((s: string) => s.toLowerCase() === styleNumber.toLowerCase()))
      );

      setWorkOrders(matchedWo);

      // 2. Fetch subtasks for each matched work order
      const subMap: Record<number, SubtaskOut[]> = {};
      await Promise.all(
        matchedWo.map(async (wo) => {
          try {
            const subs = await api.workOrders.subtasks.list(wo.id);
            if (!canLoad()) return;
            subMap[wo.id] = subs || [];
            
            // Keep subtasks collapsed until the row arrow is clicked.
            setOpenWorkOrders(prev => {
              if (prev[wo.id] !== undefined) return prev;
              return { ...prev, [wo.id]: false };
            });
          } catch {
            subMap[wo.id] = [];
          }
        })
      );
      if (!canLoad()) return;
      setSubtasksMap(subMap);

      // 3. Fetch users
      const usersList = await api.admin.users.list();
      if (!canLoad()) return;
      setAllUsers((usersList || []).filter(u => u.is_active));
    } catch (e) {
      if (canLoad()) console.error("Failed to load task tracker data", e);
    } finally {
      if (canLoad()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [styleNumber, workOrderMatchesStyle, canRead]);

  useEffect(() => {
    loadData();
  }, [loadData, version]);

  const handleSubtaskCompletionChange = async (woId: number, sub: SubtaskOut, isCompleted: boolean) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      const newStatus = isCompleted ? "completed" : "open";
      await api.workOrders.subtasks.update(woId, sub.id, { is_completed: isCompleted, status: newStatus });
      if (!canContinue()) return;
      
      // Calculate updated list of subtasks for completion check
      const currentSubs = subtasksMap[woId] || [];
      const updatedSubs = currentSubs.map(s => s.id === sub.id ? { ...s, is_completed: isCompleted } : s);
      const allDone = updatedSubs.length > 0 && updatedSubs.every(s => s.is_completed);

      // Find parent work order
      const parentWo = workOrders.find(w => w.id === woId);
      if (parentWo) {
        let targetParentStatus = parentWo.status;
        if (allDone) {
          targetParentStatus = "completed";
        } else if (parentWo.status === "completed") {
          // Revert to in_progress or open if a subtask is unchecked
          const anyDone = updatedSubs.some(s => s.is_completed);
          targetParentStatus = anyDone ? "in_progress" : "open";
        }
        
        if (targetParentStatus !== parentWo.status) {
          await api.workOrders.updateStatus(woId, { status: targetParentStatus });
          if (!canContinue()) return;
        }
      }
      
      loadData(true, canContinue);
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      alert("Failed to toggle subtask completion");
    }
  };

  const handleWorkOrderCompletionChange = async (wo: WorkOrderOut, isCompleted: boolean) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      const newStatus = isCompleted ? "completed" : "open";
      await api.workOrders.updateStatus(wo.id, { status: newStatus });
      if (!canContinue()) return;
      
      // If it has subtasks, update all subtasks to match
      const subs = subtasksMap[wo.id] || [];
      if (subs.length > 0) {
        await Promise.all(
          subs.map(sub => 
            api.workOrders.subtasks.update(wo.id, sub.id, { is_completed: isCompleted, status: newStatus })
          )
        );
        if (!canContinue()) return;
      }

      loadData(true, canContinue);
      onUpdated?.();
    } catch (err: any) {
      if (!canContinue()) return;
      console.error("Failed to toggle task completion", err);
      alert(err?.message || "Failed to toggle task completion");
    }
  };

  const toggleWorkOrderSubtasks = (woId: number) => {
    setOpenWorkOrders(prev => ({ ...prev, [woId]: !prev[woId] }));
  };

  const updateWorkOrderMetrics = async (wo: WorkOrderOut, patch: WorkOrderUpdatePayload) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      await api.workOrders.update(wo.id, patch);
      if (!canContinue()) return;
      loadData(true, canContinue);
      onUpdated?.();
    } catch (err: any) {
      if (!canContinue()) return;
      alert(err?.message || "Failed to update task metrics");
    }
  };

  const updateSubtaskMetrics = async (woId: number, sub: SubtaskOut, patch: SubtaskUpdate) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      const updated = await api.workOrders.subtasks.update(woId, sub.id, patch);
      if (!canContinue()) return;
      setSubtasksMap(prev => ({
        ...prev,
        [woId]: (prev[woId] || []).map(item => item.id === sub.id ? { ...item, ...updated } : item),
      }));
      loadData(true, canContinue);
      onUpdated?.();
    } catch (err: any) {
      if (!canContinue()) return;
      alert(err?.message || "Failed to update subtask metrics");
    }
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "";
    try {
      const d = new Date(dateStr);
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    } catch {
      return dateStr;
    }
  };

  if (loading) {
    return <PageLoadingBoundary compact loading={!!(loading)} skeleton={(
      <BodySkeleton name="Style Task Tracker" kind="list" avatar rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  return <PageLoadingBoundary compact loading={!!(loading)} skeleton={(
      <BodySkeleton name="Style Task Tracker" kind="list" avatar rows={4} />
    )}>{(
    <div className="space-y-4">
      {/* List Header and Refresh controls */}
      {!hideHeader && (
        <div className="flex items-center justify-between border-b pb-2 border-dark-border/20">
          <h3 className={`text-xs font-bold uppercase tracking-wider ${isLight ? "text-indigo-600" : "text-indigo-300"}`}>Associated Tasks</h3>
          <button
            onClick={() => loadData(true)}
            disabled={refreshing}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[10px] font-semibold disabled:opacity-40 transition-colors ${
              isLight 
                ? "border-slate-200 bg-white text-slate-700 hover:bg-slate-50" 
                : "border-dark-border bg-dark-bg2 text-dark-text2 hover:bg-dark-bg hover:text-white"
            }`}
           aria-busy={refreshing}>
            <RefreshCw size={10} />
            {refreshing ? "Reloading..." : "Refresh"}
          {refreshing && <span className="sr-only">Working…</span>}</button>
        </div>
      )}

      {/* Task Cards List */}
      <div className="space-y-3">
        {workOrders.length === 0 ? (
          <div className={`rounded-xl border px-4 py-8 text-center text-xs italic ${isLight ? "bg-slate-50 border-slate-200 text-slate-500" : "bg-dark-bg2 border-dark-border text-dark-text3"}`}>
            No active work orders mapped to style #{styleNumber}
          </div>
        ) : (
          <div className="space-y-4">
            {workOrders.map((wo) => {
              const subs = subtasksMap[wo.id] || [];
              const hasSubs = subs.length > 0;
              const isSubtasksOpen = openWorkOrders[wo.id] ?? true;
              const completedCount = subs.filter(s => s.is_completed).length;

              // Combined total duration
              const parentTotalDuration = hasSubs
                ? subs.reduce((sum, s) => sum + (s.time_spent_minutes || 0), 0)
                : (wo.time_spent_minutes || 0);
              const parentTakenDuration = hasSubs
                ? subs.reduce((sum, s) => sum + (s.actual_time_minutes || 0), 0)
                : (wo.actual_time_minutes || 0);

              return (
                <div key={wo.id} className={`space-y-3.5 transition-all ${hideHeader ? "rounded-lg px-1 py-1" : `rounded-2xl border p-4 shadow-md ${isLight ? "bg-white border-slate-200" : "bg-dark-bg2 border-dark-border"}`}`}>
                  
                  {/* Parent Work Order Header */}
                  {!hideHeader && (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          onClick={() => onSelectWorkOrder?.(wo.id)}
                          className={`flex items-center gap-1.5 text-sm font-extrabold hover:underline text-left group ${isLight ? "text-slate-900 hover:text-indigo-600" : "text-white hover:text-indigo-300"}`}
                        >
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${isLight ? "bg-slate-100 text-slate-500" : "bg-dark-bg3 text-dark-text3"}`}>
                            {wo.display_id}
                          </span>
                          <span>{wo.title}</span>
                          <ChevronRight size={13} className="opacity-0 group-hover:opacity-100 transition-opacity" />
                        </button>
                      </div>

                      <div className="flex items-center gap-2.5">
                        <DurationSummaryChip minutes={parentTotalDuration} isLight={isLight} />
                        <DurationSummaryChip minutes={parentTakenDuration} isLight={isLight} label="Taken" />

                        {/* Parent Assignee Badges on the right side */}
                        {wo.assignees && wo.assignees.map(a => (
                          <span key={a.id} className="inline-flex items-center gap-1 bg-indigo-500/10 border border-indigo-500/30 text-indigo-400 dark:text-indigo-300 px-2 py-0.5 rounded-full text-[10px] font-semibold">
                            <span className="h-3.5 w-3.5 rounded-full bg-indigo-500 text-white flex items-center justify-center text-[8px] uppercase font-bold">
                              {a.name.charAt(0)}
                            </span>
                            {a.name}
                          </span>
                        ))}

                        {/* Parent Status Pill on the right side */}
                        <span className={`px-2 py-0.5 rounded-full text-[10px] uppercase font-semibold border ${
                          wo.status === "completed" 
                            ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-500" 
                            : "bg-dark-bg3 border-dark-border text-dark-text2"
                        }`}>
                          {wo.status.replace("_", " ")}
                        </span>

                        {/* Parent Checkbox on the far right side */}
                        <input disabled={!canEdit}
                          type="checkbox"
                          checked={wo.status === "completed"}
                          onChange={(e) => handleWorkOrderCompletionChange(wo, e.target.checked)}
                          className={`h-4.5 w-4.5 rounded text-indigo-600 focus:ring-0 focus:ring-offset-0 cursor-pointer ${
                            isLight ? "border-slate-300 bg-white" : "border-dark-border bg-dark-bg3"
                          }`}
                        />
                      </div>
                    </div>
                  )}

                  {/* Horizontal solid separator matching second image */}
                  {!hideHeader && <div className="h-0.5 w-full bg-indigo-500/20 rounded" />}

                  {/* Parent Details Row (e.g. Dates & Combined Duration) */}
                  <div className="flex flex-wrap items-center gap-2 text-[10px] pl-1">
                    <WOPriorityPicker key={`WOPriorityPicker-0-${canEdit}`} disabled={!canEdit}
                      value={wo.priority || "medium"}
                      onChange={priority => updateWorkOrderMetrics(wo, { priority: priority || "medium" })}
                      size="xs"
                      iconOnly={false}
                    />
                    <SubtaskDatePicker key={`SubtaskDatePicker-1-${canEdit}`} disabled={!canEdit}
                      label="Start"
                      value={toDateInputValue(wo.started_at || wo.created_at)}
                      onChange={date => updateWorkOrderMetrics(wo, { started_at: date })}
                      size="xs"
                    />
                    <SubtaskDatePicker key={`SubtaskDatePicker-2-${canEdit}`} disabled={!canEdit}
                      label="Due"
                      value={toDateInputValue(wo.deadline)}
                      onChange={date => updateWorkOrderMetrics(wo, { deadline: date })}
                      size="xs"
                    />

                    {hideHeader && (
                      <button
                        type="button"
                        onClick={() => onSelectWorkOrder?.(wo.id)}
                        className={`max-w-full truncate rounded border px-2 py-0.5 text-left font-bold transition-colors sm:max-w-[360px] ${
                          isLight
                            ? "bg-slate-100 border-slate-200 text-slate-900 hover:bg-slate-200"
                            : "bg-dark-bg border-dark-border text-dark-text hover:border-indigo-500/35 hover:text-indigo-200"
                        }`}
                        title={wo.title || wo.description || "Untitled task"}
                      >
                        {wo.title || wo.description || "Untitled task"}
                      </button>
                    )}

                    {/* Standalone task Note */}
                    {!hasSubs && wo.pending_reason && (
                      <span className={`flex items-center gap-1 px-2 py-0.5 rounded border font-medium ${
                        isLight ? "bg-amber-50 border-amber-200 text-amber-700" : "bg-amber-500/10 border-amber-500/20 text-amber-400"
                      }`}>
                        <MessageSquare size={10} />
                        <span>Note: {wo.pending_reason}</span>
                      </span>
                    )}
                  </div>

                  {(() => {
                    const targetMetric = targetProgressMetric(wo);
                    const subtaskMetric = subtaskProgressMetric(completedCount, subs.length);
                    return (
                      <div className={`rounded-lg border px-3 py-2 ${isLight ? "border-slate-200 bg-slate-50" : "border-white/10 bg-white/[0.03]"}`}>
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className={`text-[10px] font-bold uppercase tracking-wide ${isLight ? "text-slate-500" : "text-dark-text3"}`}>Target Progress</span>
                          <span className="text-[10px] font-bold text-emerald-400">{targetMetric.hasTarget ? `${targetMetric.percent}%` : "No target"}</span>
                        </div>
                        <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                          <div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400" style={{ width: `${targetMetric.hasTarget ? targetMetric.percent : 0}%` }} />
                        </div>
                        <div className={`mb-2 grid grid-cols-3 gap-1 text-[9px] font-bold ${isLight ? "text-slate-600" : "text-dark-text2"}`}>
                          <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-500">Completed {targetMetric.done}</span>
                          <span className="rounded bg-slate-500/10 px-1.5 py-0.5">{targetMetric.hasTarget ? `Target ${targetMetric.target} ${targetMetric.unit}` : "Target not set"}</span>
                          <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-500">{targetMetric.hasTarget ? `Pending ${targetMetric.pending}` : "Pending -"}</span>
                        </div>
                        <div className={`mb-2 flex flex-wrap items-center gap-1.5 text-[9px] font-bold ${isLight ? "text-slate-600" : "text-dark-text2"}`}>
                          <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-indigo-500">Subtasks {subtaskMetric.total > 0 ? `${subtaskMetric.done}/${subtaskMetric.total}` : "0/0"}</span>
                          <span className="rounded bg-slate-500/10 px-1.5 py-0.5">Subtask {subtaskMetric.percent}%</span>
                          <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-500">Subtask Pending {subtaskMetric.pending}</span>
                        </div>
                        <div className="grid gap-2 sm:grid-cols-[90px_90px_minmax(90px,1fr)_120px_90px]">
                          <input disabled={!canEdit} type="number" min="0" value={wo.amount_done ?? 0} onChange={e => updateWorkOrderMetrics(wo, { amount_done: Number(e.target.value) || 0 })} className={`h-7 rounded border px-2 text-[11px] ${isLight ? "border-slate-200 bg-white text-slate-900" : "border-white/10 bg-dark-bg text-white"}`} title="Done amount" />
                          <input disabled={!canEdit} type="number" min="0" value={wo.amount_target ?? 0} onChange={e => updateWorkOrderMetrics(wo, { amount_target: Number(e.target.value) || 0 })} className={`h-7 rounded border px-2 text-[11px] ${isLight ? "border-slate-200 bg-white text-slate-900" : "border-white/10 bg-dark-bg text-white"}`} title="Target amount" />
                          <input disabled={!canEdit} type="text" value={wo.amount_unit || ""} onChange={e => updateWorkOrderMetrics(wo, { amount_unit: e.target.value })} placeholder="unit" className={`h-7 rounded border px-2 text-[11px] ${isLight ? "border-slate-200 bg-white text-slate-900" : "border-white/10 bg-dark-bg text-white"}`} title="Amount unit" />
                          <TaskDurationSelect key={`TaskDurationSelect-3-${canEdit}`} disabled={!canEdit} value={wo.time_spent_minutes} onChange={minutes => updateWorkOrderMetrics(wo, { time_spent_minutes: minutes })} size="sm" />
                          <TakenTimeInput key={`TakenTimeInput-4-${canEdit}`} disabled={!canEdit} value={wo.actual_time_minutes} onCommit={minutes => updateWorkOrderMetrics(wo, { actual_time_minutes: minutes })} isLight={isLight} />
                        </div>
                      </div>
                    );
                  })()}
                  {/* Subtask list section if has subtasks */}
                  {hasSubs && (
                    <div className="space-y-3">
                      {/* Collapsible Subtasks Header button */}
                      <button
                        type="button"
                        onClick={() => toggleWorkOrderSubtasks(wo.id)}
                        className={`w-full flex items-center justify-between px-3 py-1.5 rounded-lg border text-xs font-bold transition-all ${
                          isLight 
                            ? "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100" 
                            : "bg-dark-bg3 border-dark-border text-dark-text2 hover:bg-dark-bg hover:text-white"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          {isSubtasksOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                          <span>
                            {subs.length} subtasks · {completedCount}/{subs.length} done
                          </span>
                        </div>
                        <span className="italic text-[10px] opacity-60">
                          {isSubtasksOpen ? "hide" : "show"}
                        </span>
                      </button>

                      {/* Collapsible Subtasks list */}
                      {isSubtasksOpen && (
                        <div className="space-y-3 mt-3.5 pl-1">
                          {subs.map((sub) => (
                            <div
                              key={sub.id}
                              className={`p-3 rounded-xl border space-y-2.5 transition-all ${
                                isLight 
                                  ? "bg-slate-50 border-slate-200" 
                                  : "bg-dark-bg3/30 border-dark-border/40"
                              }`}
                            >
                              {/* Subtask Title Checkbox row */}
                              <div className="flex items-center gap-3">
                                <input disabled={!canEdit}
                                  type="checkbox"
                                  checked={sub.is_completed}
                                  onChange={(e) => handleSubtaskCompletionChange(wo.id, sub, e.target.checked)}
                                  className={`h-4 w-4 rounded text-indigo-600 focus:ring-0 focus:ring-offset-0 cursor-pointer ${
                                    isLight ? "border-slate-300 bg-white" : "border-dark-border bg-dark-bg3"
                                  }`}
                                />
                                <span className={`text-xs font-bold flex-1 ${
                                  sub.is_completed 
                                    ? (isLight ? "line-through text-slate-400 font-semibold" : "line-through text-dark-text3 font-semibold") 
                                    : (isLight ? "text-slate-800" : "text-white")
                                }`}>
                                  {sub.title}
                                </span>
                              </div>

                              {/* Subtask Details pill row */}
                              <div className="flex flex-wrap items-center gap-2 text-[10px]">
                                {/* Status badge */}
                                <span className={`px-2 py-0.5 rounded font-bold uppercase border ${
                                  sub.is_completed
                                    ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-500"
                                    : "bg-gray-500/10 border-gray-500/20 text-gray-500"
                                }`}>
                                  {sub.is_completed ? "COMPLETED" : "OPEN"}
                                </span>

                                <WOPriorityPicker key={`WOPriorityPicker-5-${canEdit}`} disabled={!canEdit}
                                  value={sub.priority || "medium"}
                                  onChange={priority => updateSubtaskMetrics(wo.id, sub, { priority: priority || "medium" })}
                                  size="xs"
                                  iconOnly={false}
                                />

                                {/* Assignee Pill with logo */}
                                <span className="inline-flex items-center gap-1 bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 dark:text-indigo-300 px-2 py-0.5 rounded-full text-[10px] font-semibold">
                                  <span className="h-3.5 w-3.5 rounded-full bg-indigo-500 text-white flex items-center justify-center text-[8px] uppercase font-bold">
                                    {(sub.assignee_name || "U").charAt(0)}
                                  </span>
                                  {sub.assignee_name || "Unassigned"}
                                </span>

                                <SubtaskDatePicker key={`SubtaskDatePicker-6-${canEdit}`} disabled={!canEdit}
                                  label="Start"
                                  value={toDateInputValue(sub.start_date)}
                                  onChange={date => updateSubtaskMetrics(wo.id, sub, { start_date: date })}
                                  size="xs"
                                />
                                <SubtaskDatePicker key={`SubtaskDatePicker-7-${canEdit}`} disabled={!canEdit}
                                  label="Due"
                                  value={toDateInputValue(sub.deadline)}
                                  onChange={date => updateSubtaskMetrics(wo.id, sub, { deadline: date })}
                                  size="xs"
                                />

                                <div className="flex items-center gap-1">
                                  <span className={`font-semibold uppercase ${isLight ? "text-slate-500" : "text-dark-text3"}`}>Plan:</span>
                                  <TaskDurationSelect key={`TaskDurationSelect-8-${canEdit}`} disabled={!canEdit} value={sub.time_spent_minutes} onChange={minutes => updateSubtaskMetrics(wo.id, sub, { time_spent_minutes: minutes })} size="xs" />
                                </div>
                                <div className="flex items-center gap-1">
                                  <span className={`font-semibold uppercase ${isLight ? "text-slate-500" : "text-dark-text3"}`}>Taken:</span>
                                  <TakenTimeInput key={`TakenTimeInput-9-${canEdit}`} disabled={!canEdit} value={sub.actual_time_minutes} onCommit={minutes => updateSubtaskMetrics(wo.id, sub, { actual_time_minutes: minutes })} isLight={isLight} />
                                </div>

                                {/* Note Label */}
                                {sub.pending_reason && (
                                  <span className={`flex items-center gap-1 px-1.5 py-0.5 rounded border ${
                                    isLight ? "bg-amber-50 border-amber-200 text-amber-700" : "bg-amber-500/10 border-amber-500/20 text-amber-400"
                                  }`}>
                                    <MessageSquare size={10} />
                                    <span>Note: {sub.pending_reason}</span>
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  )}</PageLoadingBoundary>;
}

type BulkTrackerProduct = { style_number: string; vendor?: string | null; first_image_url?: string | null };

type BulkTrackerColumnKey = "style" | "woId" | "task" | "subtask" | "assignee" | "status" | "priority" | "start" | "due" | "plan" | "taken" | "progress" | "doneCount" | "targetCount" | "note" | "done" | "actions";

const BULK_TRACKER_COLUMNS: { key: BulkTrackerColumnKey; label: string; locked?: boolean }[] = [
  { key: "style", label: "Style", locked: true },
  { key: "woId", label: "WO ID" },
  { key: "task", label: "Task" },
  { key: "subtask", label: "Subtask" },
  { key: "assignee", label: "Assignee" },
  { key: "status", label: "Status" },
  { key: "priority", label: "Priority" },
  { key: "start", label: "Start" },
  { key: "due", label: "Due" },
  { key: "plan", label: "Plan" },
  { key: "taken", label: "Taken" },
  { key: "progress", label: "Progress" },
  { key: "doneCount", label: "Done" },
  { key: "targetCount", label: "Target" },
  { key: "note", label: "Note" },
  { key: "done", label: "Complete" },
  { key: "actions", label: "Expand" },
];

const DEFAULT_BULK_TRACKER_VISIBLE_COLUMNS = BULK_TRACKER_COLUMNS.reduce((acc, column) => {
  acc[column.key] = true;
  return acc;
}, {} as Record<BulkTrackerColumnKey, boolean>);

const BULK_TRACKER_PREF_KEY = "workOrders.bulkTaskTracker.table";
type BulkTrackerSortKey = Exclude<BulkTrackerColumnKey, "actions">;
type BulkTrackerSortConfig = { key: BulkTrackerSortKey; direction: "asc" | "desc" } | null;
type BulkTrackerPreference = {
  visibleColumns?: Partial<Record<BulkTrackerColumnKey, boolean>>;
  sort?: BulkTrackerSortConfig;
};

const SORTABLE_BULK_TRACKER_KEYS = new Set<BulkTrackerSortKey>([
  "style", "woId", "task", "subtask", "assignee", "status", "priority", "start", "due", "plan", "taken", "progress", "doneCount", "targetCount", "note", "done",
]);

const STATUS_SORT_RANK: Record<string, number> = {
  open: 0,
  in_progress: 1,
  on_hold: 2,
  completed: 3,
  done: 3,
};

const PRIORITY_SORT_RANK: Record<string, number> = {
  low: 0,
  normal: 1,
  medium: 1,
  high: 2,
  urgent: 3,
};

type BulkTrackerSheetRow = {
  key: string;
  type: "task" | "subtask" | "empty";
  product: BulkTrackerProduct;
  workOrder?: WorkOrderOut;
  subtask?: SubtaskOut;
  taskTitle: string;
  subtaskTitle?: string;
  assignees: string[];
  status?: string;
  priority?: string;
  startDate?: string | null;
  dueDate?: string | null;
  timeMinutes?: number | null;
  actualMinutes?: number | null;
  amountDone?: number | null;
  amountTarget?: number | null;
  amountUnit?: string | null;
  progressPercent?: number | null;
  completedCount?: number;
  pendingCount?: number;
  note?: string | null;
  completed: boolean;
  subtaskSummary?: string;
  subtaskCount?: number;
  isExpanded?: boolean;
};

type TrackerSortValue = string | number | null;

function trackerDateSortValue(dateStr?: string | null): number | null {
  if (!dateStr) return null;
  const raw = String(dateStr);
  const date = new Date(raw.includes("T") ? raw : `${raw}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

function trackerCountMetrics(row: BulkTrackerSheetRow) {
  const targetMetric = targetProgressMetric({
    amount_done: row.amountDone,
    amount_target: row.amountTarget,
    amount_unit: row.amountUnit,
    progress_percent: row.progressPercent,
  });
  const subtaskMetric = subtaskProgressMetric(row.completedCount || 0, (row.completedCount || 0) + (row.pendingCount || 0));
  return {
    targetMetric,
    subtaskMetric,
    showTarget: targetMetric.hasTarget,
    showSubtasks: subtaskMetric.total > 0,
  };
}

function trackerPrimaryDoneValue(row: BulkTrackerSheetRow): number | null {
  if (row.type === "empty") return null;
  return Number(row.amountDone || 0);
}

function trackerPrimaryTargetValue(row: BulkTrackerSheetRow): number | null {
  if (row.type === "empty") return null;
  const target = Number(row.amountTarget || 0);
  return target > 0 ? target : null;
}

function trackerRowSortValue(row: BulkTrackerSheetRow, key: BulkTrackerSortKey): TrackerSortValue {
  switch (key) {
    case "style":
      return row.product.style_number || null;
    case "woId":
      return row.workOrder?.display_id || (row.workOrder ? `WO-${row.workOrder.id}` : null);
    case "task":
      return row.taskTitle || null;
    case "subtask":
      return row.subtaskTitle || row.subtaskSummary || null;
    case "assignee":
      return row.assignees.join(", ") || null;
    case "status": {
      const normalized = String(row.status || "").toLowerCase();
      return normalized ? STATUS_SORT_RANK[normalized] ?? normalized : null;
    }
    case "priority": {
      const normalized = String(row.priority || "").toLowerCase();
      return normalized ? PRIORITY_SORT_RANK[normalized] ?? normalized : null;
    }
    case "start":
      return trackerDateSortValue(row.startDate);
    case "due":
      return trackerDateSortValue(row.dueDate);
    case "plan":
      return Number(row.timeMinutes || 0);
    case "taken":
      return Number(row.actualMinutes || 0);
    case "progress": {
      const { targetMetric, showTarget } = trackerCountMetrics(row);
      return showTarget ? targetMetric.percent : null;
    }
    case "doneCount":
      return trackerPrimaryDoneValue(row);
    case "targetCount":
      return trackerPrimaryTargetValue(row);
    case "note":
      return row.note || null;
    case "done":
      return row.completed ? 1 : 0;
    default:
      return null;
  }
}

function compareTrackerRows(a: BulkTrackerSheetRow, b: BulkTrackerSheetRow, sort: NonNullable<BulkTrackerSortConfig>) {
  if (a.type === "empty" && b.type !== "empty") return 1;
  if (a.type !== "empty" && b.type === "empty") return -1;

  const aValue = trackerRowSortValue(a, sort.key);
  const bValue = trackerRowSortValue(b, sort.key);
  const aMissing = aValue === null || aValue === undefined || aValue === "";
  const bMissing = bValue === null || bValue === undefined || bValue === "";

  if (aMissing && !bMissing) return 1;
  if (!aMissing && bMissing) return -1;
  if (aMissing && bMissing) return 0;

  let result = 0;
  if (typeof aValue === "number" && typeof bValue === "number") {
    result = aValue - bValue;
  } else {
    result = String(aValue).localeCompare(String(bValue), undefined, { numeric: true, sensitivity: "base" });
  }

  return sort.direction === "asc" ? result : -result;
}

function sortTrackerRows(rows: BulkTrackerSheetRow[], sort: BulkTrackerSortConfig) {
  if (!sort) return rows;

  type Group = { parent: BulkTrackerSheetRow; subtasks: BulkTrackerSheetRow[]; index: number };
  const groups: Group[] = [];
  let currentGroup: Group | null = null;

  rows.forEach(row => {
    if (row.type === "subtask" && currentGroup) {
      currentGroup.subtasks.push(row);
      return;
    }

    currentGroup = { parent: row, subtasks: [], index: groups.length };
    groups.push(currentGroup);
  });

  const sortedGroups = groups.map(group => ({
    ...group,
    subtasks: group.subtasks
      .map((row, index) => ({ row, index }))
      .sort((a, b) => compareTrackerRows(a.row, b.row, sort) || a.index - b.index)
      .map(item => item.row),
  }));

  sortedGroups.sort((a, b) => {
    const aSortRow = sort.key === "subtask" && a.subtasks.length ? a.subtasks[0] : a.parent;
    const bSortRow = sort.key === "subtask" && b.subtasks.length ? b.subtasks[0] : b.parent;
    return compareTrackerRows(aSortRow, bSortRow, sort) || a.index - b.index;
  });

  return sortedGroups.flatMap(group => [group.parent, ...group.subtasks]);
}

interface BulkStyleTaskTrackerProps {
  canEdit?: boolean;
  selectedProducts: BulkTrackerProduct[];
  onSelectWorkOrder?: (id: number) => void;
  version?: number;
  onUpdated?: () => void;
}

export function BulkStyleTaskTracker({ selectedProducts, onSelectWorkOrder, version, onUpdated, canEdit = true }: BulkStyleTaskTrackerProps) {
  const { beginWrite, canRead, writeScope } = useTrackerWriteScope(canEdit, JSON.stringify(selectedProducts.map(product => product.style_number)));
  const { theme } = useTheme();
  const isLight = theme === "light";

  const [searchTerm, setSearchTerm] = useState<string>("");
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [workOrders, setWorkOrders] = useState<WorkOrderOut[]>([]);
  const [bulkSubtasksMap, setBulkSubtasksMap] = useState<Record<number, SubtaskOut[]>>({});
  const [expandedWorkOrders, setExpandedWorkOrders] = useState<Record<number, boolean>>({});
  const [updatingWorkOrderId, setUpdatingWorkOrderId] = useState<number | null>(null);
  useEffect(() => { setUpdatingWorkOrderId(null); }, [writeScope]);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const trackerPrefsSaveTimer = useRef<number | null>(null);
  const [trackerPrefsLoaded, setTrackerPrefsLoaded] = useState(false);
  const [trackerSort, setTrackerSort] = useState<BulkTrackerSortConfig>(null);
  const [visibleColumns, setVisibleColumns] = useState<Record<BulkTrackerColumnKey, boolean>>(() => ({
    ...DEFAULT_BULK_TRACKER_VISIBLE_COLUMNS,
    style: true,
    actions: true,
  }));

  useEffect(() => {
    let cancelled = false;
    api.getPreference<BulkTrackerPreference>(BULK_TRACKER_PREF_KEY)
      .then(({ value }) => {
        if (cancelled || !value) return;
        if (value.visibleColumns) {
          setVisibleColumns({
            ...DEFAULT_BULK_TRACKER_VISIBLE_COLUMNS,
            ...value.visibleColumns,
            style: true,
            actions: true,
          });
        }
        const savedSort = value.sort;
        if (savedSort?.key && SORTABLE_BULK_TRACKER_KEYS.has(savedSort.key) && (savedSort.direction === "asc" || savedSort.direction === "desc")) {
          setTrackerSort(savedSort);
        }
      })
      .catch(err => console.warn("Failed to load task tracker preference", err))
      .finally(() => {
        if (!cancelled) setTrackerPrefsLoaded(true);
      });

    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!trackerPrefsLoaded) return;
    if (trackerPrefsSaveTimer.current) window.clearTimeout(trackerPrefsSaveTimer.current);
    trackerPrefsSaveTimer.current = window.setTimeout(() => {
      api.setPreference<BulkTrackerPreference>(BULK_TRACKER_PREF_KEY, { visibleColumns, sort: trackerSort })
        .catch(err => console.warn("Failed to save task tracker preference", err));
    }, 350);

    return () => {
      if (trackerPrefsSaveTimer.current) window.clearTimeout(trackerPrefsSaveTimer.current);
    };
  }, [visibleColumns, trackerSort, trackerPrefsLoaded]);

  const toggleTrackerSort = (key: BulkTrackerSortKey) => {
    setTrackerSort(prev => {
      if (prev?.key === key) return { key, direction: prev.direction === "asc" ? "desc" : "asc" };
      return { key, direction: "asc" };
    });
  };

  const isTrackerColumnVisible = useCallback((key: BulkTrackerColumnKey) => {
    if (key === "actions") return true;
    const column = BULK_TRACKER_COLUMNS.find(item => item.key === key);
    return column?.locked || visibleColumns[key] !== false;
  }, [visibleColumns]);

  const hiddenColumnStyles = useMemo(() => BULK_TRACKER_COLUMNS
    .map((column, index) => isTrackerColumnVisible(column.key) ? "" : `.bulk-style-task-tracker-table th:nth-child(${index + 1}), .bulk-style-task-tracker-table td:nth-child(${index + 1}) { display: none; }`)
    .filter(Boolean)
    .join("\n"), [isTrackerColumnVisible]);

  const selectedColumnCount = BULK_TRACKER_COLUMNS.filter(column => isTrackerColumnVisible(column.key)).length;

  const toggleTrackerColumn = (key: BulkTrackerColumnKey) => {
    const column = BULK_TRACKER_COLUMNS.find(item => item.key === key);
    if (column?.locked) return;
    setVisibleColumns(prev => ({ ...prev, [key]: prev[key] === false }));
  };

  const resetTrackerColumns = () => setVisibleColumns(DEFAULT_BULK_TRACKER_VISIBLE_COLUMNS);

  const loadWorkOrders = useCallback(async (canContinue: () => boolean = () => true) => {
    const canLoad = () => canRead() && canContinue();
    if (!canLoad()) return;
    try {
      const list = await api.workOrders.list({});
      if (!canLoad()) return;
      setWorkOrders(list || []);
    } catch (err) {
      if (!canLoad()) return;
      console.error(err);
      setWorkOrders([]);
    }
  }, [canRead]);

  useEffect(() => {
    loadWorkOrders();
  }, [loadWorkOrders, version]);

  const bulkWorkOrderMatchesStyle = useCallback((workOrder: any, styleNum: string) => {
    if (!styleNum) return false;
    const normalizedStyle = styleNum.toLowerCase().trim();
    if (workOrder.imported_from && workOrder.imported_from.toLowerCase() === normalizedStyle) {
      return true;
    }
    const candidates = [
      workOrder.sku,
      workOrder.title,
      workOrder.description,
    ].filter(Boolean).map(value => String(value).toLowerCase());
    if (candidates.some(value => value === normalizedStyle || value.includes(normalizedStyle))) {
      return true;
    }
    if (workOrder.assigned_styles && workOrder.assigned_styles.some((s: string) => s.toLowerCase() === styleNum.toLowerCase())) {
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadSheetSubtasks = async () => {
      const matchedIds = Array.from(new Set(
        workOrders
          .filter(wo => selectedProducts.some(product => bulkWorkOrderMatchesStyle(wo, product.style_number)))
          .map(wo => wo.id)
      ));
      if (matchedIds.length === 0) {
        setBulkSubtasksMap({});
        return;
      }

      const entries = await Promise.all(
        matchedIds.map(async id => {
          try {
            const subs = await api.workOrders.subtasks.list(id);
            return [id, subs || []] as const;
          } catch {
            return [id, []] as const;
          }
        })
      );

      if (!cancelled) {
        setBulkSubtasksMap(Object.fromEntries(entries));
      }
    };

    loadSheetSubtasks();
    return () => { cancelled = true; };
  }, [selectedProducts, workOrders, bulkWorkOrderMatchesStyle, version]);

  const handleBulkWorkOrderCompletionChange = async (wo: WorkOrderOut, isCompleted: boolean) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      setUpdatingWorkOrderId(wo.id);
      const newStatus = isCompleted ? "completed" : "open";
      await api.workOrders.updateStatus(wo.id, { status: newStatus });
      if (!canContinue()) return;

      const subs = await api.workOrders.subtasks.list(wo.id).catch(() => []);
      if (!canContinue()) return;
      if (subs.length > 0) {
        await Promise.all(
          subs.map(sub =>
            api.workOrders.subtasks.update(wo.id, sub.id, { is_completed: isCompleted, status: newStatus })
          )
        );
        if (!canContinue()) return;
        setBulkSubtasksMap(prev => ({
          ...prev,
          [wo.id]: subs.map(sub => ({ ...sub, is_completed: isCompleted, status: newStatus })),
        }));
      }

      await loadWorkOrders(canContinue);
      if (!canContinue()) return;
      onUpdated?.();
    } catch (err: any) {
      if (!canContinue()) return;
      console.error("Failed to toggle task completion", err);
      alert(err?.message || "Failed to toggle task completion");
    } finally {
      if (canContinue()) setUpdatingWorkOrderId(null);
    }
  };

  const handleBulkSubtaskCompletionChange = async (wo: WorkOrderOut, sub: SubtaskOut, isCompleted: boolean) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    try {
      setUpdatingWorkOrderId(wo.id);
      const newStatus = isCompleted ? "completed" : "open";
      await api.workOrders.subtasks.update(wo.id, sub.id, { is_completed: isCompleted, status: newStatus });
      if (!canContinue()) return;

      const currentSubs = bulkSubtasksMap[wo.id] || [];
      const updatedSubs = currentSubs.map(item =>
        item.id === sub.id ? { ...item, is_completed: isCompleted, status: newStatus } : item
      );
      setBulkSubtasksMap(prev => ({ ...prev, [wo.id]: updatedSubs }));

      const allDone = updatedSubs.length > 0 && updatedSubs.every(item => item.is_completed);
      const anyDone = updatedSubs.some(item => item.is_completed);
      const nextParentStatus = allDone ? "completed" : wo.status === "completed" ? (anyDone ? "in_progress" : "open") : wo.status;
      if (nextParentStatus !== wo.status) {
        await api.workOrders.updateStatus(wo.id, { status: nextParentStatus });
        if (!canContinue()) return;
      }

      await loadWorkOrders(canContinue);
      if (!canContinue()) return;
      onUpdated?.();
    } catch (err: any) {
      if (!canContinue()) return;
      console.error("Failed to toggle subtask completion", err);
      alert(err?.message || "Failed to toggle subtask completion");
    } finally {
      if (canContinue()) setUpdatingWorkOrderId(null);
    }
  };

  const updateBulkTrackerRow = async (row: BulkTrackerSheetRow, patch: WorkOrderUpdatePayload | SubtaskUpdate) => {
    const canContinue = beginWrite();
    if (!canContinue()) return;
    if (!row.workOrder || row.type === "empty") return;

    try {
      setUpdatingWorkOrderId(row.workOrder.id);
      if (row.type === "subtask" && row.subtask) {
        const updated = await api.workOrders.subtasks.update(row.workOrder.id, row.subtask.id, patch as SubtaskUpdate);
        if (!canContinue()) return;
        setBulkSubtasksMap(prev => ({
          ...prev,
          [row.workOrder!.id]: (prev[row.workOrder!.id] || []).map(item => item.id === row.subtask!.id ? { ...item, ...updated } : item),
        }));
      } else {
        await api.workOrders.update(row.workOrder.id, patch as WorkOrderUpdatePayload);
        if (!canContinue()) return;
        await loadWorkOrders(canContinue);
        if (!canContinue()) return;
      }
      onUpdated?.();
    } catch (err: any) {
      if (!canContinue()) return;
      console.error("Failed to update tracker row", err);
      alert(err?.message || "Failed to update tracker row");
    } finally {
      if (canContinue()) setUpdatingWorkOrderId(null);
    }
  };
  const formatSheetDate = (dateStr: string | null | undefined) => {
    if (!dateStr) return "-";
    try {
      const d = new Date(dateStr);
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    } catch {
      return dateStr;
    }
  };

  const normalizeStatus = (status: string | null | undefined) => String(status || "open").replace("_", " ");

  const statusClass = (status: string | null | undefined) => {
    const normalized = String(status || "open").toLowerCase();
    if (normalized === "completed") return "border-emerald-500/30 bg-emerald-500/10 text-emerald-400";
    if (normalized === "in_progress") return "border-blue-500/30 bg-blue-500/10 text-blue-400";
    return isLight
      ? "border-slate-200 bg-slate-100 text-slate-700"
      : "border-amber-500/30 bg-amber-500/10 text-amber-400";
  };

  const priorityClass = (priority: string | null | undefined) => {
    const normalized = String(priority || "low").toLowerCase();
    if (normalized === "urgent" || normalized === "high") return "border-red-500/30 bg-red-500/10 text-red-400";
    if (normalized === "medium") return "border-amber-500/30 bg-amber-500/10 text-amber-400";
    return "border-blue-500/30 bg-blue-500/10 text-blue-400";
  };

  const toggleBulkSheetWorkOrder = (workOrderId: number) => {
    setExpandedWorkOrders(prev => ({ ...prev, [workOrderId]: !prev[workOrderId] }));
  };

  const filterKey = (value: unknown) => String(value || "").trim().toLowerCase() || "unassigned";
  const filterLabel = (value: string) => (
    value === "unassigned"
      ? "Unassigned"
      : value.split(/[\s_-]+/).filter(Boolean).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(" ")
  );

  const filterOptions = useMemo(() => {
    const assignees = new Map<string, string>();
    const statuses = new Set<string>();
    const priorities = new Set<string>();

    const addAssignee = (name: unknown) => {
      const key = filterKey(name);
      assignees.set(key, key === "unassigned" ? "Unassigned" : String(name));
    };

    selectedProducts.forEach(product => {
      workOrders
        .filter(wo => bulkWorkOrderMatchesStyle(wo, product.style_number))
        .forEach(wo => {
          const parentAssignees = (wo.assignees || []).map(assignee => assignee.name).filter(Boolean);
          if (parentAssignees.length) parentAssignees.forEach(addAssignee);
          else addAssignee("unassigned");
          statuses.add(filterKey(wo.status || "open"));
          priorities.add(filterKey(wo.priority || "low"));

          (bulkSubtasksMap[wo.id] || []).forEach(subtask => {
            addAssignee(subtask.assignee_name || "unassigned");
            statuses.add(filterKey(subtask.is_completed ? "completed" : subtask.status || "open"));
            priorities.add(filterKey(subtask.priority || "low"));
          });
        });
    });

    return {
      assignees: Array.from(assignees.entries()).sort((a, b) => a[1].localeCompare(b[1])),
      statuses: Array.from(statuses).sort(),
      priorities: Array.from(priorities).sort(),
    };
  }, [selectedProducts, workOrders, bulkSubtasksMap, bulkWorkOrderMatchesStyle]);

  const sheetRows = useMemo<BulkTrackerSheetRow[]>(() => {
    const rows: BulkTrackerSheetRow[] = [];
    const query = searchTerm.trim().toLowerCase();
    const matchesQuery = (values: Array<unknown>) => {
      if (!query) return true;
      return values.filter(Boolean).join(" ").toLowerCase().includes(query);
    };
    const filtersActive = assigneeFilter !== "all" || statusFilter !== "all" || priorityFilter !== "all" || Boolean(query);
    const matchesFilters = (assignees: string[], status?: string | null, priority?: string | null) => {
      const assigneeKeys = assignees.length ? assignees.map(filterKey) : ["unassigned"];
      return (assigneeFilter === "all" || assigneeKeys.includes(assigneeFilter))
        && (statusFilter === "all" || filterKey(status || "open") === statusFilter)
        && (priorityFilter === "all" || filterKey(priority || "low") === priorityFilter);
    };

    selectedProducts.forEach(product => {
      const matchedOrders = workOrders.filter(wo => bulkWorkOrderMatchesStyle(wo, product.style_number));

      if (matchedOrders.length === 0) {
        if (assigneeFilter !== "all" || statusFilter !== "all" || priorityFilter !== "all") return;
        const emptyRow: BulkTrackerSheetRow = {
          key: `empty-${product.style_number}`,
          type: "empty",
          product,
          taskTitle: "No task assigned",
          assignees: [],
          completed: false,
        };
        if (matchesQuery([product.style_number, product.vendor, emptyRow.taskTitle])) rows.push(emptyRow);
        return;
      }

      matchedOrders.forEach(wo => {
        const subtasks = bulkSubtasksMap[wo.id] || [];
        const completedCount = subtasks.filter(sub => sub.is_completed).length;
        const taskTitle = wo.title || wo.description || "Untitled task";
        const parentAssignees = (wo.assignees || []).map(assignee => assignee.name).filter(Boolean);
        const parentMatches = matchesQuery([
          product.style_number,
          product.vendor,
          wo.display_id,
          taskTitle,
          parentAssignees.join(" "),
          wo.status,
          wo.priority,
          wo.pending_reason,
        ]) && matchesFilters(parentAssignees, wo.status, wo.priority);
        const matchingSubtasks = subtasks.filter(subtask => (
          matchesQuery([
            product.style_number,
            product.vendor,
            wo.display_id,
            taskTitle,
            subtask.title,
            subtask.assignee_name,
            subtask.status,
            subtask.priority,
            subtask.pending_reason,
          ]) && matchesFilters([subtask.assignee_name || "Unassigned"], subtask.is_completed ? "completed" : subtask.status || "open", subtask.priority || "low")
        ));

        if (!parentMatches && matchingSubtasks.length === 0) return;

        const isExpanded = Boolean(expandedWorkOrders[wo.id]);

        rows.push({
          key: `task-${product.style_number}-${wo.id}`,
          type: "task",
          product,
          workOrder: wo,
          taskTitle,
          assignees: parentAssignees,
          status: wo.status,
          priority: wo.priority || "low",
          startDate: wo.started_at || wo.created_at,
          dueDate: wo.deadline,
          timeMinutes: wo.time_spent_minutes || 0,
          actualMinutes: wo.actual_time_minutes || 0,
          amountDone: wo.amount_done || 0,
          amountTarget: wo.amount_target || 0,
          amountUnit: wo.amount_unit || null,
          progressPercent: wo.progress_percent || 0,
          completedCount,
          pendingCount: Math.max(subtasks.length - completedCount, 0),
          note: wo.pending_reason,
          completed: wo.status === "completed",
          subtaskSummary: subtasks.length > 0 ? `${subtasks.length} subtasks - ${completedCount}/${subtasks.length} done` : "0 subtasks",
          subtaskCount: subtasks.length,
          isExpanded,
        });

        const subtasksToRender = isExpanded
          ? (filtersActive ? matchingSubtasks : subtasks)
          : [];

        subtasksToRender.forEach(subtask => {
          rows.push({
            key: `subtask-${product.style_number}-${wo.id}-${subtask.id}`,
            type: "subtask",
            product,
            workOrder: wo,
            subtask,
            taskTitle,
            subtaskTitle: subtask.title,
            assignees: [subtask.assignee_name || "Unassigned"],
            status: subtask.is_completed ? "completed" : subtask.status || "open",
            priority: subtask.priority || "low",
            startDate: subtask.start_date,
            dueDate: subtask.deadline,
            timeMinutes: subtask.time_spent_minutes || 0,
            actualMinutes: subtask.actual_time_minutes || 0,
            amountDone: subtask.amount_done || 0,
            amountTarget: subtask.amount_target || 0,
            amountUnit: subtask.amount_unit || null,
            progressPercent: subtask.progress_percent || 0,
            completedCount: subtask.is_completed ? 1 : 0,
            pendingCount: subtask.is_completed ? 0 : 1,
            note: subtask.pending_reason,
            completed: subtask.is_completed,
          });
        });
      });
    });

    return sortTrackerRows(rows, trackerSort);
  }, [selectedProducts, workOrders, bulkSubtasksMap, expandedWorkOrders, bulkWorkOrderMatchesStyle, searchTerm, assigneeFilter, statusFilter, priorityFilter, trackerSort]);

  const cellClass = `border-b px-3 py-2 align-middle ${isLight ? "border-slate-200" : "border-dark-border/60"}`;
  const headerClass = `sticky top-0 z-10 border-b px-3 py-2 text-left text-[10px] font-black uppercase tracking-wider ${
    isLight ? "border-slate-200 bg-slate-100 text-slate-500" : "border-dark-border bg-dark-bg3 text-dark-text3"
  }`;
  const stickyHeaderBase = `${headerClass} z-40`;
  const stickyHeaderEdge = isLight ? "shadow-[8px_0_12px_-12px_rgba(15,23,42,0.45)]" : "shadow-[8px_0_12px_-12px_rgba(0,0,0,0.85)]";
  const filterSelectClass = `h-7 rounded-md border px-2 text-[10px] font-semibold focus:outline-none focus:ring-1 focus:ring-indigo-500 ${
    isLight ? "border-slate-300 bg-white text-slate-900" : "border-dark-border bg-dark-bg3 text-white"
  }`;
  const rowClass = (row: BulkTrackerSheetRow) => {
    if (row.type === "empty") return isLight ? "bg-slate-50/70 text-slate-500" : "bg-dark-bg3/25 text-dark-text3";
    if (row.type === "subtask") return isLight ? "bg-white hover:bg-slate-50" : "bg-dark-bg2 hover:bg-dark-bg3/70";
    return isLight ? "bg-white hover:bg-slate-50" : "bg-dark-bg2/80 hover:bg-dark-bg3";
  };
  const stickyCellBgClass = (row: BulkTrackerSheetRow) => {
    if (isLight) return row.type === "empty" ? "bg-slate-50 group-hover:bg-slate-50" : "bg-white group-hover:bg-slate-50";
    if (row.type === "empty") return "bg-dark-bg3 group-hover:bg-dark-bg3";
    if (row.type === "subtask") return "bg-dark-bg2 group-hover:bg-dark-bg3";
    return "bg-dark-bg2 group-hover:bg-dark-bg3";
  };
  const stickyCellClass = (row: BulkTrackerSheetRow, leftClass: string, edge = false) => `${cellClass} sticky ${leftClass} z-20 ${stickyCellBgClass(row)} ${
    edge ? (isLight ? "shadow-[8px_0_12px_-12px_rgba(15,23,42,0.45)]" : "shadow-[8px_0_12px_-12px_rgba(0,0,0,0.85)]") : ""
  }`;

  const sortArrow = (key: BulkTrackerSortKey) => {
    if (trackerSort?.key !== key) return <span className={isLight ? "text-slate-400" : "text-dark-text3"}>-</span>;
    const Icon = trackerSort.direction === "asc" ? ChevronUp : ChevronDown;
    return <Icon size={11} className="inline-block text-indigo-400" />;
  };

  function SortableTrackerTh({ sortKey, label, className = "", align = "left" }: { sortKey: BulkTrackerSortKey; label: string; className?: string; align?: "left" | "center" }) {
    const active = trackerSort?.key === sortKey;
    return (
      <th
        className={`${headerClass} ${className} cursor-pointer select-none ${active ? "text-indigo-500 dark:text-indigo-300" : ""}`}
        onClick={() => toggleTrackerSort(sortKey)}
        title={`Sort by ${label}`}
      >
        <span className={`inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors ${align === "center" ? "justify-center" : "justify-start"} ${active ? "border border-indigo-400/40 bg-indigo-500/15 text-indigo-500 dark:text-indigo-200" : "hover:text-indigo-500 dark:hover:text-indigo-300"}`}>
          <span>{label}</span>
          <span className="inline-flex w-3 justify-center opacity-80">{sortArrow(sortKey)}</span>
        </span>
      </th>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className={`text-[10px] font-bold uppercase tracking-wider ${isLight ? "text-slate-500" : "text-dark-text3"}`}>
          Selected Styles Tracker Sheet ({selectedProducts.length} selected)
        </div>
        <div className="flex w-full flex-wrap items-center justify-end gap-2 lg:w-auto">
          <ColumnVisibilityMenu menu="style-task-tracker" columns={BULK_TRACKER_COLUMNS.filter(column => column.key !== "actions")} isVisible={isTrackerColumnVisible} onToggle={toggleTrackerColumn} onReset={resetTrackerColumns} />
          <select value={assigneeFilter} onChange={(event) => setAssigneeFilter(event.target.value)} className={filterSelectClass} title="Filter by assignee">
            <option value="all">All assignees</option>
            {filterOptions.assignees.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className={filterSelectClass} title="Filter by status">
            <option value="all">All status</option>
            {filterOptions.statuses.map(value => (
              <option key={value} value={value}>{filterLabel(value)}</option>
            ))}
          </select>
          <select value={priorityFilter} onChange={(event) => setPriorityFilter(event.target.value)} className={filterSelectClass} title="Filter by priority">
            <option value="all">All priority</option>
            {filterOptions.priorities.map(value => (
              <option key={value} value={value}>{filterLabel(value)}</option>
            ))}
          </select>
          <div className="relative w-full sm:w-72">
            <span className={`absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none ${isLight ? "text-slate-400" : "text-dark-text3"}`}>
              <Search size={12} />
            </span>
            <input
              type="text"
              placeholder="Search style number..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className={`pl-8 pr-7 py-1 h-7 text-[10px] w-full rounded-md border focus:outline-none focus:ring-1 focus:ring-indigo-500 ${
                isLight 
                  ? "bg-white border-slate-300 text-slate-900" 
                  : "bg-dark-bg3 border-dark-border text-white"
              }`}
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm("")}
                className={`absolute inset-y-0 right-0 flex items-center pr-2.5 hover:text-white ${isLight ? "text-slate-400 hover:text-slate-900" : "text-dark-text3"}`}
              >
                <X size={10} />
              </button>
            )}
          </div>
        </div>
      </div>

      {hiddenColumnStyles && <style>{hiddenColumnStyles}</style>}
      <div className={`overflow-hidden rounded-xl border ${isLight ? "border-slate-200 bg-white" : "border-dark-border bg-dark-bg2"}`}>
        <div className="max-h-[62vh] overflow-auto custom-scrollbar">
          <ColorableTable id="StyleTaskTracker-1"><table className="bulk-style-task-tracker-table w-full min-w-[1360px] border-collapse text-left text-xs">
            <thead>
              <tr>
                <SortableTrackerTh sortKey="style" label="Style" className="left-0 z-40 w-[150px] min-w-[150px]" />
                <SortableTrackerTh sortKey="woId" label="WO ID" className={`left-[150px] z-40 w-[90px] min-w-[90px] ${stickyHeaderEdge}`} />
                <SortableTrackerTh sortKey="task" label="Task" className="w-[210px]" />
                <SortableTrackerTh sortKey="subtask" label="Subtask" className="w-[210px]" />
                <SortableTrackerTh sortKey="assignee" label="Assignee" className="w-[150px]" />
                <SortableTrackerTh sortKey="status" label="Status" className="w-[95px]" />
                <SortableTrackerTh sortKey="priority" label="Priority" className="w-[95px]" />
                <SortableTrackerTh sortKey="start" label="Start" className="w-[90px]" />
                <SortableTrackerTh sortKey="due" label="Due" className="w-[90px]" />
                <SortableTrackerTh sortKey="plan" label="Plan" className="w-[90px]" />
                <SortableTrackerTh sortKey="taken" label="Taken" className="w-[90px]" />
                <SortableTrackerTh sortKey="progress" label="Progress" className="w-[120px]" />
                <SortableTrackerTh sortKey="doneCount" label="Done" className="w-[80px]" />
                <SortableTrackerTh sortKey="targetCount" label="Target" className="w-[120px]" />
                <SortableTrackerTh sortKey="note" label="Note" className="w-[210px]" />
                <SortableTrackerTh sortKey="done" label="Complete" className="w-[80px] text-center" align="center" />
                <th className={`${headerClass} w-[46px] text-center`}></th>
              </tr>
            </thead>
            <tbody>
              {sheetRows.length === 0 ? (
                <tr>
                  <td colSpan={selectedColumnCount} className={`px-4 py-10 text-center text-xs italic ${isLight ? "text-slate-500" : "text-dark-text3"}`}>
                    No matching tracker rows found.
                  </td>
                </tr>
              ) : sheetRows.map(row => {
                const isUpdating = Boolean(row.workOrder && updatingWorkOrderId === row.workOrder.id);

                return (
                  <tr key={row.key} className={`group ${rowClass(row)} h-[52px]`}>
                    <td className={`${stickyCellClass(row, "left-0")} w-[150px] min-w-[150px]`}>
                      <div className="flex items-center gap-2">
                        <span className={`h-10 w-8 shrink-0 overflow-hidden rounded-md border ${isLight ? "border-slate-200 bg-slate-100" : "border-dark-border bg-dark-bg"}`}>
                          {row.product.first_image_url ? (
                            <img src={row.product.first_image_url} alt={row.product.style_number} className="h-full w-full object-cover" />
                          ) : (
                            <span className="flex h-full w-full items-center justify-center">
                              <Package size={12} className={isLight ? "text-slate-400" : "text-dark-text3"} />
                            </span>
                          )}
                        </span>
                        <span className="min-w-0">
                          <span className={`block truncate text-xs font-black ${isLight ? "text-indigo-600" : "text-indigo-300"}`}>
                            {row.product.style_number}
                          </span>
                        </span>
                      </div>
                    </td>
                    <td className={`${stickyCellClass(row, "left-[150px]", true)} w-[90px] min-w-[90px]`}>
                      {row.workOrder ? (
                        <button
                          type="button"
                          onClick={() => onSelectWorkOrder?.(row.workOrder!.id)}
                          className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold transition-colors ${
                            isLight ? "border border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-200" : "border border-dark-border bg-dark-bg text-dark-text2 hover:border-indigo-500/40 hover:text-indigo-200"
                          }`}
                        >
                          {row.workOrder.display_id || `WO-${row.workOrder.id}`}
                        </button>
                      ) : (
                        <span className="text-[10px] italic">No task</span>
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.workOrder ? (
                        <button
                          type="button"
                          onClick={() => onSelectWorkOrder?.(row.workOrder!.id)}
                          className={`max-w-[190px] truncate text-left font-bold transition-colors ${
                            row.type === "task"
                              ? (isLight ? "text-slate-900 hover:text-indigo-600" : "text-dark-text hover:text-indigo-200")
                              : (isLight ? "text-slate-600 hover:text-indigo-600" : "text-dark-text2 hover:text-indigo-200")
                          }`}
                          title={row.taskTitle}
                        >
                          {row.taskTitle}
                        </button>
                      ) : (
                        <span className="italic">{row.taskTitle}</span>
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.type === "task" ? (
                        row.subtaskCount ? (
                          <button
                            type="button"
                            onClick={() => row.workOrder && toggleBulkSheetWorkOrder(row.workOrder.id)}
                            className={`inline-flex rounded-md border px-2 py-0.5 text-[10px] font-bold transition-colors ${
                              isLight
                                ? "border-slate-200 bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-indigo-600"
                                : "border-dark-border bg-dark-bg text-dark-text3 hover:border-indigo-500/40 hover:text-indigo-200"
                            }`}
                            title={row.isExpanded ? "Hide subtasks" : "Show subtasks"}
                          >
                            <span>{row.subtaskSummary}</span>
                          </button>
                        ) : (
                          <span className={`inline-flex rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                            isLight ? "border-slate-200 bg-slate-100 text-slate-600" : "border-dark-border bg-dark-bg text-dark-text3"
                          }`}>
                            Task only
                          </span>
                        )
                      ) : row.type === "subtask" ? (
                        <span className={`block max-w-[190px] truncate border-l-2 pl-2 font-bold ${
                          isLight ? "border-indigo-300 text-slate-900" : "border-indigo-500/50 text-dark-text"
                        }`} title={row.subtaskTitle}>
                          {row.subtaskTitle}
                        </span>
                      ) : (
                        <span className="italic">-</span>
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.assignees.length > 0 ? (
                        <div className="flex max-w-[140px] flex-wrap gap-1">
                          {row.assignees.map(name => (
                            <span key={`${row.key}-${name}`} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              isLight ? "border-indigo-200 bg-indigo-50 text-indigo-700" : "border-indigo-500/30 bg-indigo-500/10 text-indigo-300"
                            }`}>
                              <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-indigo-500 text-[8px] font-bold uppercase text-white">
                                {name.charAt(0)}
                              </span>
                              <span className="truncate">{name}</span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className={`inline-flex items-center gap-1 text-[10px] ${isLight ? "text-slate-400" : "text-dark-text3"}`}>
                          <User size={10} />
                          Unassigned
                        </span>
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.status ? (
                        <span className={`rounded border px-2 py-0.5 text-[9px] font-black uppercase ${statusClass(row.status)}`}>
                          {normalizeStatus(row.status)}
                        </span>
                      ) : (
                        <span>-</span>
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.type === "empty" ? (
                        <span>-</span>
                      ) : (
                        <WOPriorityPicker key={`WOPriorityPicker-10-${canEdit}`}
                          value={row.priority || "medium"}
                          onChange={priority => updateBulkTrackerRow(row, { priority: priority || "medium" })}
                          size="xs"
                          iconOnly={false}
                          disabled={!canEdit || (isUpdating)}
                        />
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.type === "empty" ? (
                        <span>-</span>
                      ) : (
                        <SubtaskDatePicker key={`SubtaskDatePicker-11-${canEdit}`}
                          label="Start"
                          value={toDateInputValue(row.startDate)}
                          onChange={date => updateBulkTrackerRow(row, row.type === "subtask" ? { start_date: date } : { started_at: date })}
                          size="xs"
                          disabled={!canEdit || (isUpdating)}
                        />
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.type === "empty" ? (
                        <span>-</span>
                      ) : (
                        <SubtaskDatePicker key={`SubtaskDatePicker-12-${canEdit}`}
                          label="Due"
                          value={toDateInputValue(row.dueDate)}
                          onChange={date => updateBulkTrackerRow(row, { deadline: date })}
                          size="xs"
                          disabled={!canEdit || (isUpdating)}
                        />
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.type === "empty" ? (
                        <span>-</span>
                      ) : (
                        <TaskDurationSelect key={`TaskDurationSelect-13-${canEdit}`}
                          value={row.timeMinutes || 0}
                          onChange={minutes => updateBulkTrackerRow(row, { time_spent_minutes: minutes })}
                          size="xs"
                          disabled={!canEdit || (isUpdating)}
                        />
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.type === "empty" ? (
                        <span>-</span>
                      ) : (
                        <TakenTimeInput key={`TakenTimeInput-14-${canEdit}`}
                          value={row.actualMinutes || 0}
                          onCommit={minutes => updateBulkTrackerRow(row, { actual_time_minutes: minutes })}
                          disabled={!canEdit || (isUpdating)}
                          isLight={isLight}
                        />
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.type === "empty" ? (
                        <span>-</span>
                      ) : (() => {
                        const { targetMetric, showTarget } = trackerCountMetrics(row);

                        if (!showTarget) {
                          return <span className={isLight ? "text-slate-400" : "text-dark-text3"}>-</span>;
                        }

                        return (
                          <ProgressHoverBadge
                            label="Target"
                            percent={targetMetric.percent}
                            done={targetMetric.done}
                            target={targetMetric.target}
                            pending={targetMetric.pending}
                            unit={targetMetric.unit}
                            variant="target"
                            isLight={isLight}
                          />
                        );
                      })()}
                    </td>
                    <td className={cellClass}>
                      {row.type === "empty" ? (
                        <span>-</span>
                      ) : (
                        <DoneCountInput key={`DoneCountInput-15-${canEdit}`}
                          value={row.amountDone || 0}
                          onCommit={done => updateBulkTrackerRow(row, { amount_done: done })}
                          disabled={!canEdit || (isUpdating)}
                          isLight={isLight}
                        />
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.type === "empty" ? (
                        <span>-</span>
                      ) : (
                        <TargetCountInput key={`TargetCountInput-16-${canEdit}`}
                          value={row.amountTarget || 0}
                          unit={row.amountUnit || "units"}
                          onCommit={(target, unit) => updateBulkTrackerRow(row, { amount_target: target, amount_unit: unit })}
                          disabled={!canEdit || (isUpdating)}
                          isLight={isLight}
                        />
                      )}
                    </td>
                    <td className={cellClass}>
                      {row.note ? (
                        <span className={`inline-flex max-w-[190px] items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold ${
                          isLight ? "border-amber-200 bg-amber-50 text-amber-700" : "border-amber-500/25 bg-amber-500/10 text-amber-400"
                        }`} title={row.note}>
                          <MessageSquare size={10} className="shrink-0" />
                          <span className="truncate">{row.note}</span>
                        </span>
                      ) : (
                        <span className={isLight ? "text-slate-400" : "text-dark-text3"}>-</span>
                      )}
                    </td>
                    <td className={`${cellClass} text-center`}>
                      {row.type === "empty" || !row.workOrder ? (
                        <span className={isLight ? "text-slate-300" : "text-dark-text3"}>-</span>
                      ) : (
                        <input
                          type="checkbox"
                          checked={row.completed}
                          disabled={!canEdit || (isUpdating)}
                          onChange={(event) => {
                            if (row.type === "subtask" && row.subtask) {
                              handleBulkSubtaskCompletionChange(row.workOrder!, row.subtask, event.target.checked);
                            } else {
                              handleBulkWorkOrderCompletionChange(row.workOrder!, event.target.checked);
                            }
                          }}
                          className={`h-4 w-4 rounded text-indigo-600 focus:ring-0 focus:ring-offset-0 disabled:cursor-wait disabled:opacity-50 ${
                            isLight ? "border-slate-300 bg-white" : "border-dark-border bg-dark-bg3"
                          }`}
                          title={row.type === "subtask" ? "Mark subtask complete" : "Mark task complete"}
                        />
                      )}
                    </td>
                    <td className={`${cellClass} text-center`}>
                      {row.type === "task" && row.workOrder && row.subtaskCount ? (
                        <button
                          type="button"
                          onClick={() => toggleBulkSheetWorkOrder(row.workOrder!.id)}
                          className={`inline-flex h-6 w-6 translate-y-1 items-center justify-center rounded-md border transition-colors ${
                            isLight
                              ? "border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100 hover:text-indigo-600"
                              : "border-dark-border bg-dark-bg text-dark-text3 hover:border-indigo-500/40 hover:bg-dark-bg3 hover:text-indigo-200"
                          }`}
                          title={row.isExpanded ? "Hide subtasks" : "Show subtasks"}
                        >
                          {row.isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </button>
                      ) : (
                        <span className={isLight ? "text-slate-300" : "text-dark-text3"}>-</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></ColorableTable>
        </div>
      </div>
    </div>
  );
}

