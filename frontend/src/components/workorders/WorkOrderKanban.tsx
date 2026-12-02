import React, { useState, useEffect, useMemo, useRef } from "react";
import type { WorkOrderOut, SubtaskOut, AdminUserOut } from "../../types/workOrders";
import { api } from "../../lib/api";
import { Paperclip, AlertCircle, Inbox, RefreshCw, UserCheck, ChevronRight, Check, User, Calendar, Flag, CircleDashed, CheckCircle2, Plus, ChevronDown, Trash2 } from "lucide-react";
import ReAssignModal from "./ReAssignModal";
import { WOStatusPicker, WOPriorityPicker, WOAssigneePicker, SubtaskDatePicker } from "./WOSelectors";
import TaskDurationSelect from "./TaskDurationSelect";
import { isPastDue as isPastDueSafe } from "../../lib/dates";

interface WorkOrderKanbanProps {
  workOrders: WorkOrderOut[];
  isAdmin: boolean;
  onSelectWorkOrder: (id: number) => void;
  onStatusChange: (id: number, newStatus: string) => void;
  onPriorityChange?: (id: number, newPriority: string) => void;
  onUpdated?: () => void;
  canEdit?: boolean;
  sourceKey?: string | number;
  embedded?: boolean;
}

// Atomic-dark column palette — each column gets its own accent
const COLUMNS = [
  { id: "pending_approval", label: "Pending Approval", accent: "amber", color: "text-amber-800 dark:text-amber-300", headerBg: "bg-amber-50 dark:bg-gradient-to-b dark:from-amber-500/[0.10] dark:to-transparent", border: "border-amber-300 dark:border-amber-500/25", dotBg: "bg-amber-400" },
  { id: "open",        label: "To Do",       accent: "slate",   color: "text-slate-700 dark:text-slate-300",   headerBg: "bg-slate-100 dark:bg-gradient-to-b dark:from-slate-500/[0.10] dark:to-transparent", border: "border-slate-300 dark:border-slate-500/25", dotBg: "bg-slate-400" },
  { id: "in_progress", label: "In Progress", accent: "sky",     color: "text-sky-800 dark:text-sky-300",     headerBg: "bg-sky-50 dark:bg-gradient-to-b dark:from-sky-500/[0.10] dark:to-transparent", border: "border-sky-300 dark:border-sky-500/25", dotBg: "bg-sky-400" },
  { id: "on_hold",     label: "On Hold",     accent: "amber",   color: "text-amber-800 dark:text-amber-300",   headerBg: "bg-amber-50 dark:bg-gradient-to-b dark:from-amber-500/[0.10] dark:to-transparent", border: "border-amber-300 dark:border-amber-500/25", dotBg: "bg-amber-400" },
  { id: "completed",   label: "Done",        accent: "emerald", color: "text-emerald-800 dark:text-emerald-300", headerBg: "bg-emerald-50 dark:bg-gradient-to-b dark:from-emerald-500/[0.10] dark:to-transparent", border: "border-emerald-300 dark:border-emerald-500/25", dotBg: "bg-emerald-400" },
];

const progressForWorkOrder = (wo: WorkOrderOut) => {
  const target = Number(wo.amount_target || 0);
  const done = Number(wo.amount_done || 0);
  if (target > 0) return Math.max(0, Math.min(100, Math.round((done / target) * 100)));
  return Math.max(0, Math.min(100, Math.round(Number(wo.progress_percent || 0))));
};

const amountTextForWorkOrder = (wo: WorkOrderOut) => {
  const done = Number(wo.amount_done || 0);
  const target = Number(wo.amount_target || 0);
  const unit = wo.amount_unit || "units";
  return target > 0 ? `${done}/${target} ${unit}` : `${done} ${unit}`;
};

/* Exported so the task tracker's board draws its avatars from the same palette
   and the same hash — the same person keeps the same colour on both boards. */
export const getAvatarColor = (name: string) => {
  const colors = [
    "bg-red-500/20 text-red-400 border-red-500/30", "bg-orange-500/20 text-orange-400 border-orange-500/30",
    "bg-amber-500/20 text-amber-400 border-amber-500/30", "bg-green-500/20 text-green-400 border-green-500/30",
    "bg-emerald-500/20 text-emerald-400 border-emerald-500/30", "bg-teal-500/20 text-teal-400 border-teal-500/30",
    "bg-cyan-500/20 text-cyan-400 border-cyan-500/30", "bg-blue-500/20 text-blue-400 border-blue-500/30",
    "bg-indigo-500/20 text-indigo-400 border-indigo-500/30", "bg-violet-500/20 text-violet-400 border-violet-500/30",
    "bg-purple-500/20 text-purple-400 border-purple-500/30", "bg-fuchsia-500/20 text-fuchsia-400 border-fuchsia-500/30",
    "bg-pink-500/20 text-pink-400 border-pink-500/30", "bg-rose-500/20 text-rose-400 border-rose-500/30",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return colors[Math.abs(hash) % colors.length];
};

export default function WorkOrderKanban({ workOrders, isAdmin: originalIsAdmin, onSelectWorkOrder, onStatusChange, onPriorityChange, onUpdated, canEdit = true, sourceKey, embedded = false }: WorkOrderKanbanProps) {
  const isAdmin = originalIsAdmin && canEdit;
  const mountedRef = useRef(false);
  const sourceScope = useMemo(() => ({}), [sourceKey]);
  type WritePermission = "update_status" | "update" | "assign" | "subtask";
  const writeScopesRef = useRef<Record<string, { allowed: boolean; source: object }>>({});
  const writeScopes: typeof writeScopesRef.current = {};
  for (const wo of workOrders) {
    for (const permission of ["update_status", "update", "assign", "subtask"] as const) {
      const key = `${wo.id}:${permission}`;
      const allowed = isAdmin && Boolean(wo.permissions?.[permission]);
      const previous = writeScopesRef.current[key];
      writeScopes[key] = previous?.allowed === allowed && previous.source === sourceScope
        ? previous : { allowed, source: sourceScope };
    }
  }
  writeScopesRef.current = writeScopes;
  const liveRef = useRef({ sourceScope, workOrders, isAdmin });
  liveRef.current = { sourceScope, workOrders, isAdmin };
  const canRead = (id?: number) => mountedRef.current && liveRef.current.sourceScope === sourceScope
    && (id === undefined || liveRef.current.workOrders.some(wo => wo.id === id));
  const beginWrite = (id: number, permission: WritePermission, additional?: WritePermission) => {
    const scopes = [permission, ...(additional ? [additional] : [])].map(key => ({ key: `${id}:${key}`, scope: writeScopes[`${id}:${key}`] }));
    return () => canRead(id) && scopes.every(({ key, scope }) => !!scope?.allowed && writeScopesRef.current[key] === scope);
  };
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [localOrders, setLocalOrders] = useState<WorkOrderOut[]>(workOrders);
  const [reAssignTarget, setReAssignTarget] = useState<WorkOrderOut | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [subtaskCache, setSubtaskCache] = useState<Record<number, SubtaskOut[]>>({});
  const [allUsers, setAllUsers] = useState<AdminUserOut[]>([]);
  const [addingSubtaskWoId, setAddingSubtaskWoId] = useState<number | null>(null);
  const [newSubTitle, setNewSubTitle] = useState("");
  const [assigneeOverrides, setAssigneeOverrides] = useState<Record<number, { id: number; name: string }[]>>({});
  // Track which card just moved — trigger an arrival animation
  const [justMoved, setJustMoved] = useState<Set<number>>(new Set());

  useEffect(() => {
    setReAssignTarget(null);
    setAddingSubtaskWoId(null);
    setNewSubTitle("");
    setSubtaskCache({});
    setExpanded(new Set());
    setAssigneeOverrides({});
  }, [sourceScope]);
  useEffect(() => {
    if (reAssignTarget && !beginWrite(reAssignTarget.id, "assign")()) setReAssignTarget(null);
    if (addingSubtaskWoId !== null && !beginWrite(addingSubtaskWoId, "subtask")()) {
      setAddingSubtaskWoId(null);
      setNewSubTitle("");
    }
  }, [isAdmin, workOrders, reAssignTarget, addingSubtaskWoId]);

  React.useEffect(() => { setLocalOrders(workOrders); }, [workOrders]);
  React.useEffect(() => {
    let cancelled = false;

    const loadAssignableUsers = async () => {
      try {
        const users = await api.workOrders.assignees();
        const filteredUsers = users.filter(user => user.is_active);
        if (!cancelled && canRead()) setAllUsers(filteredUsers);
      } catch {
        if (!cancelled && canRead()) setAllUsers([]);
      }
    };

    loadAssignableUsers();
    return () => { cancelled = true; };
  }, [sourceScope]);

  const toggleExpand = async (wo: WorkOrderOut) => {
    const id = wo.id;
    if (!canRead(id)) return;
    const willOpen = !expanded.has(id);
    setExpanded((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
    if (willOpen && !subtaskCache[id]) {
      try {
        const subs = await api.workOrders.subtasks.list(id);
        if (!canRead(id)) return;
        setSubtaskCache((prev) => ({ ...prev, [id]: subs }));
      } catch {
        if (canRead(id)) setSubtaskCache((prev) => ({ ...prev, [id]: [] }));
      }
    }
  };

  const markMoved = (id: number) => {
    if (!canRead(id)) return;
    setJustMoved((prev) => new Set(prev).add(id));
    setTimeout(() => {
      if (!canRead(id)) return;
      setJustMoved((prev) => { const n = new Set(prev); n.delete(id); return n; });
    }, 650);
  };

  const handleStatusPick = async (wo: WorkOrderOut, next: string) => {
    const canContinue = beginWrite(wo.id, "update_status");
    if (!canContinue() || wo.status === next) return;
    const oldStatus = wo.status;
    setLocalOrders((prev) => prev.map((w) => (w.id === wo.id ? { ...w, status: next } : w)));
    markMoved(wo.id);
    try { await onStatusChange(wo.id, next); }
    catch { if (canContinue()) setLocalOrders((prev) => prev.map((w) => (w.id === wo.id ? { ...w, status: oldStatus } : w))); }
  };

  const handlePriorityPick = async (wo: WorkOrderOut, next: string) => {
    const canContinue = beginWrite(wo.id, "update");
    if (!canContinue() || wo.priority === next || !onPriorityChange) return;
    const oldP = wo.priority;
    setLocalOrders((prev) => prev.map((w) => (w.id === wo.id ? { ...w, priority: next } : w)));
    try { await onPriorityChange(wo.id, next); }
    catch { if (canContinue()) setLocalOrders((prev) => prev.map((w) => (w.id === wo.id ? { ...w, priority: oldP } : w))); }
  };

  const getUserDisplayName = (user?: { username?: string; name?: string; email?: string } | null) =>
    user?.username || user?.name || user?.email || "Assigned";

  const handleAssigneePick = async (wo: WorkOrderOut, userId: number | null, selected?: { id: number | string; username?: string; name?: string; email?: string } | null) => {
    const canContinue = beginWrite(wo.id, "assign");
    if (!canContinue()) return;
    const oldAssignees = wo.assignees || [];
    const nextAssignees = userId ? [userId] : [];
    const selectedUser = selected || (userId ? allUsers.find((u) => Number(u.id) === Number(userId)) : null);
    const selectedName = getUserDisplayName(selectedUser);
    const optimisticAssignees = userId ? [{ id: userId, name: selectedName }] : [];
    setAssigneeOverrides((prev) => ({ ...prev, [wo.id]: optimisticAssignees }));
    setLocalOrders((prev) => prev.map((w) => (
      w.id === wo.id
        ? { ...w, assignees: optimisticAssignees }
        : w
    )));
    try {
      const updated = await api.workOrders.update(wo.id, { assignees: nextAssignees });
      if (!canContinue()) return;
      setAssigneeOverrides((prev) => {
        const next = { ...prev };
        delete next[wo.id];
        return next;
      });
      setLocalOrders((prev) => prev.map((w) => (w.id === wo.id ? updated : w)));
      onUpdated?.();
    } catch (err) {
      if (!canContinue()) return;
      console.error("Failed to save work order assignee", err);
      setAssigneeOverrides((prev) => {
        const next = { ...prev };
        delete next[wo.id];
        return next;
      });
      setLocalOrders((prev) => prev.map((w) => (w.id === wo.id ? { ...w, assignees: oldAssignees } : w)));
    }
  };

  const handleDragStart = (e: React.DragEvent, id: number) => {
    if (!beginWrite(id, "update_status")()) return;
    e.dataTransfer.setData("text/plain", id.toString());
    e.dataTransfer.effectAllowed = "move";
  };
  const handleDragOver = (e: React.DragEvent, colId: string) => {
    if (!canRead() || !liveRef.current.isAdmin) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverCol !== colId) setDragOverCol(colId);
  };
  const handleDragLeave = (_e: React.DragEvent, colId: string) => {
    if (!canRead()) return;
    if (dragOverCol === colId) setDragOverCol(null);
  };
  const handleDrop = async (e: React.DragEvent, colId: string) => {
    if (!canRead() || !liveRef.current.isAdmin) return;
    e.preventDefault();
    setDragOverCol(null);
    const idStr = e.dataTransfer.getData("text/plain");
    if (!idStr) return;
    const id = parseInt(idStr, 10);
    const canContinue = beginWrite(id, "update_status");
    if (!canContinue()) return;
    const wo = localOrders.find(w => w.id === id);
    if (wo && wo.permissions?.update_status && wo.status !== colId) {
      const oldStatus = wo.status;
      setLocalOrders(prev => prev.map(w => w.id === id ? { ...w, status: colId } : w));
      markMoved(id);
      try { await onStatusChange(id, colId); }
      catch { if (canContinue()) setLocalOrders(prev => prev.map(w => w.id === id ? { ...w, status: oldStatus } : w)); }
    }
  };

  const isPastDue = isPastDueSafe;

  return (
    <>
      <style>{`
        @keyframes wo-card-arrive {
          0%   { opacity: 0; transform: translateY(-16px) scale(0.94); filter: blur(2px); }
          60%  { opacity: 1; transform: translateY(4px)   scale(1.02); filter: blur(0); }
          100% { opacity: 1; transform: translateY(0)     scale(1); filter: blur(0); }
        }
        @keyframes wo-card-glow {
          0%,100% { box-shadow: 0 4px 16px rgba(0,0,0,0.25); }
          40%     { box-shadow: 0 4px 30px rgba(99,102,241,0.55), 0 0 0 1px rgba(167,139,250,0.35); }
        }
        @keyframes wo-subtask-slide {
          from { opacity: 0; transform: translateY(-6px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        .wo-card-arrive { animation: wo-card-arrive 620ms cubic-bezier(.34,1.56,.64,1) both, wo-card-glow 900ms ease-out; }
        .wo-subtask-slide > * { animation: wo-subtask-slide 300ms ease-out both; }
        .wo-subtask-slide > *:nth-child(1) { animation-delay: 0ms; }
        .wo-subtask-slide > *:nth-child(2) { animation-delay: 40ms; }
        .wo-subtask-slide > *:nth-child(3) { animation-delay: 80ms; }
        .wo-subtask-slide > *:nth-child(4) { animation-delay: 120ms; }
        .wo-subtask-slide > *:nth-child(5) { animation-delay: 160ms; }
        .wo-subtask-slide > *:nth-child(6) { animation-delay: 200ms; }
      `}</style>
      <div className={`flex gap-4 overflow-x-auto pb-4 ${embedded ? "h-full min-h-0" : "h-[calc(100vh-280px)] min-h-[500px]"}`}>
        {COLUMNS.map(col => {
          const columnOrders = localOrders.filter(w => w.status === col.id);
          const isDragTarget = dragOverCol === col.id;

          return (
            <div
              key={col.id}
              className={`flex-none w-72 flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-slate-50/70 shadow-sm backdrop-blur-sm transition-all dark:border-white/[0.06] dark:bg-white/[0.02] ${isDragTarget ? "ring-2 ring-indigo-400/50" : ""}`}
              onDragOver={e => handleDragOver(e, col.id)}
              onDragLeave={e => handleDragLeave(e, col.id)}
              onDrop={e => handleDrop(e, col.id)}
            >
              {/* Column header — atomic-dark with accent glow */}
              <div className={`flex items-center justify-between border-b border-slate-200 px-3.5 py-3 dark:border-white/[0.06] ${col.headerBg}`}>
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${col.dotBg} shadow-[0_0_8px_currentColor]`} />
                  <h3 className={`font-bold text-[13px] tracking-tight ${col.color}`}>{col.label}</h3>
                </div>
                <span className={`rounded-full border bg-white px-2 py-0.5 text-[11px] font-semibold dark:bg-white/[0.03] ${col.border} ${col.color}`}>
                  {columnOrders.length}
                </span>
              </div>

              {/* Cards */}
              <div className="p-3 flex-1 overflow-y-auto space-y-3">
                {columnOrders.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-8 opacity-40">
                    <Inbox size={28} />
                    <p className="text-sm mt-2">No tasks</p>
                  </div>
                ) : (
                  columnOrders.map(wo => {
                    const isExpanded = expanded.has(wo.id);
                    const subs = subtaskCache[wo.id] ?? [];
                    const done = wo.subtask_completed ?? 0;
                    const total = wo.subtask_total ?? 0;
                    const isJustMoved = justMoved.has(wo.id);
                    const visibleAssignees = assigneeOverrides[wo.id] ?? wo.assignees ?? [];
                    return (
                    <div
                      key={wo.id + ":" + String(isAdmin) + ":" + JSON.stringify(wo.permissions)}
                      draggable={isAdmin && Boolean(wo.permissions?.update_status)}
                      onDragStart={e => handleDragStart(e, wo.id)}
                      className={`group relative rounded-xl border border-slate-200 bg-white shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-lg dark:border-white/[0.08] dark:bg-gradient-to-br dark:from-white/[0.05] dark:via-white/[0.03] dark:to-white/[0.05] dark:hover:border-white/[0.18] ${isAdmin ? "cursor-grab active:cursor-grabbing" : ""} ${isJustMoved ? "wo-card-arrive" : ""}`}
                    >
                      {/* Subtle accent glow at the top edge — atomic dark cue */}
                      <div className={`pointer-events-none absolute inset-x-3 top-0 h-px bg-gradient-to-r from-transparent via-${col.accent}-400/40 to-transparent`} />

                      {/* Clickable card body */}
                      <div className="p-3 cursor-pointer" onClick={() => { if (canRead(wo.id)) onSelectWorkOrder(wo.id); }}>
                        {/* Title row */}
                        <div className="flex justify-between items-start mb-2">
                          <div className="line-clamp-2 text-sm font-bold leading-snug text-slate-900 transition-colors group-hover:text-indigo-700 dark:text-dark-text dark:group-hover:text-white">
                            {wo.title}
                          </div>
                          {wo.display_id && (
                            <div className="ml-2 shrink-0 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[9px] text-slate-500 dark:border-white/[0.06] dark:bg-white/[0.04] dark:text-dark-text3">
                              {wo.display_id}
                            </div>
                          )}
                        </div>

                        {/* Assignees (left) · Status + Priority pills (right) — one row */}
                        <div className="flex items-center justify-between gap-2 mb-2 text-xs" onClick={(e) => e.stopPropagation()}>
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <WOAssigneePicker
                              value={visibleAssignees[0]?.id ?? null}
                              users={allUsers}
                              onChange={(nextUserId, selectedUser) => handleAssigneePick(wo, nextUserId, selectedUser)}
                              size="xs"
                              displayName={visibleAssignees[0]?.name || null}
                              disabled={!isAdmin || !wo.permissions?.assign}
                            />
                            {visibleAssignees.length > 1 && (
                              <div className="flex items-center rounded-full border border-white/[0.06] bg-white/[0.04] px-2 py-0.5 text-[10px] font-bold text-dark-text3">
                                +{visibleAssignees.length - 1}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <WOStatusPicker
                              value={wo.status}
                              onChange={(next) => handleStatusPick(wo, next)}
                              size="xs"
                              disabled={!isAdmin || !wo.permissions?.update_status}
                            />
                            <WOPriorityPicker
                              value={wo.priority}
                              onChange={(next) => handlePriorityPick(wo, next)}
                              size="xs"
                              disabled={!isAdmin || !wo.permissions?.update || !onPriorityChange}
                            />
                          </div>
                        </div>

                        {(wo.recurrence_rule || wo.attachment_count > 0) && (
                          <div className="flex items-center justify-end gap-1.5 border-t border-white/[0.05] pt-2 text-xs text-dark-text3">
                            {wo.recurrence_rule && (
                              <span title={`Repeats ${wo.recurrence_rule}`} className="flex">
                                <RefreshCw size={12} className="text-indigo-400" />
                              </span>
                            )}
                            {wo.attachment_count > 0 && (
                              <div className="flex items-center gap-1 rounded border border-white/[0.06] bg-white/[0.04] px-1.5 py-0.5">
                                <Paperclip size={12} /> {wo.attachment_count}
                              </div>
                            )}
                          </div>
                        )}

                        <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 dark:border-white/[0.06] dark:bg-white/[0.025]">
                          <div className="mb-1 flex items-center justify-between gap-2 text-[9px] font-bold text-dark-text3">
                            <span>Progress</span>
                            <span className="text-emerald-700 dark:text-emerald-300">{progressForWorkOrder(wo)}% · {amountTextForWorkOrder(wo)}</span>
                          </div>
                          <div className="h-1 overflow-hidden rounded-full bg-white/[0.08]">
                            <div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400" style={{ width: `${progressForWorkOrder(wo)}%` }} />
                          </div>
                        </div>
                        {/* Subtask progress bar — always visible, dimmed when 0 */}
                        <div className="mt-2 flex items-center gap-2">
                          <div className="flex-1 h-1 bg-white/[0.06] rounded-full overflow-hidden">
                            <div
                              className={`h-full bg-gradient-to-r from-${col.accent}-500 to-${col.accent}-400 rounded-full shadow-[0_0_6px_currentColor] transition-all`}
                              style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }}
                            />
                          </div>
                          <span className="text-[9px] text-dark-text3 tabular-nums shrink-0">
                            {done}/{total}
                          </span>
                        </div>
                      </div>

                      {/* Subtask expand row — always visible on every card */}
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); toggleExpand(wo); }}
                        className="w-full px-3 py-1.5 border-t border-white/[0.05] flex items-center gap-1.5 text-[10px] text-dark-text3 hover:text-dark-text hover:bg-white/[0.03] transition-colors"
                      >
                        <ChevronRight size={11} className={`transition-transform duration-200 ${isExpanded ? "rotate-90" : ""}`} />
                        {total > 0 ? (
                          <>
                            <span className="font-medium">{total} subtask{total > 1 ? "s" : ""}</span>
                            <span className="text-dark-text3">·</span>
                            <span className="tabular-nums">{done}/{total} done</span>
                          </>
                        ) : (
                          <span className="font-medium">Subtasks</span>
                        )}
                        <span className="ml-auto text-[9px] italic text-dark-text3 opacity-60">{isExpanded ? "hide" : "view"}</span>
                      </button>

                      {/* Expanded subtask list — video-style icon pins per row */}
                      {isExpanded && (
                        <fieldset disabled={!isAdmin || !wo.permissions?.subtask} className="wo-subtask-slide min-w-0 px-3 pt-1.5 pb-2 space-y-2 border-t border-white/[0.05] bg-white/[0.015]">
                          {subs.length === 0 && total === 0 ? (
                            <div className="text-[10px] text-dark-text3 italic py-1 text-center">No subtasks yet</div>
                          ) : (
                            <div className="space-y-1.5">
                              {subs.map((sub) => {
                                const subOverdue = sub.deadline && !sub.is_completed && isPastDueSafe(sub.deadline);
                                const subPriority = sub.priority || wo.priority || "medium";
                                const subStatus = sub.status || (sub.is_completed ? "completed" : "open");
                                const effectiveAssignee = sub.assigned_to || (wo.assignees && wo.assignees.length > 0 ? wo.assignees[0].id : null);

                                return (
                                  <div
                                    key={sub.id}
                                    className="rounded-lg border border-slate-200 dark:border-white/[0.05] bg-slate-50/80 dark:bg-white/[0.02] hover:border-slate-300 dark:hover:border-white/[0.12] hover:bg-slate-100/80 dark:hover:bg-white/[0.04] px-2 py-1.5 transition-colors space-y-1 group"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <div className="flex items-center justify-between gap-1.5">
                                      <div className="flex items-center gap-1.5 flex-1 min-w-0">
                                        <button
                                          onClick={async (e) => {
                                            e.stopPropagation();
                                            const canContinue = beginWrite(wo.id, "subtask");
                                            if (!canContinue()) return;
                                            const newComp = !sub.is_completed;
                                            await api.workOrders.subtasks.update(wo.id, sub.id, { is_completed: newComp, status: newComp ? "completed" : "open" });
                                            if (!canContinue()) return;
                                            const updated = await api.workOrders.subtasks.list(wo.id);
                                            if (!canContinue()) return;
                                            setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                            onUpdated?.();
                                          }}
                                          className={`w-3.5 h-3.5 rounded border shrink-0 flex items-center justify-center transition-all ${sub.is_completed ? "bg-indigo-500 border-indigo-500 shadow-[0_0_6px_rgba(99,102,241,0.5)]" : "border-slate-400 dark:border-white/25 hover:border-indigo-500"}`}
                                          aria-label={sub.is_completed ? "Mark incomplete" : "Mark complete"}
                                        >
                                          {sub.is_completed && <Check size={9} className="text-white" />}
                                        </button>
                                        <span className={`text-[11px] flex-1 leading-snug font-medium truncate ${sub.is_completed ? "line-through text-slate-400 dark:text-dark-text3" : "text-slate-900 dark:text-white"}`}>
                                          {sub.title}
                                        </span>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={async (e) => {
                                          e.stopPropagation();
                                          const canContinue = beginWrite(wo.id, "subtask");
                                          if (!canContinue()) return;
                                          try {
                                            await api.workOrders.subtasks.delete(wo.id, sub.id);
                                            if (!canContinue()) return;
                                            const updated = await api.workOrders.subtasks.list(wo.id);
                                            if (!canContinue()) return;
                                            setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                            onUpdated?.();
                                          } catch (err) {
                                            if (canContinue()) console.error("Failed to delete subtask:", err);
                                          }
                                        }}
                                        className="p-1 text-slate-400 dark:text-dark-text3 hover:text-rose-500 dark:hover:text-rose-400 transition-colors rounded shrink-0 opacity-80 group-hover:opacity-100"
                                        title="Delete subtask"
                                      >
                                        <Trash2 size={11} />
                                      </button>
                                    </div>

                                    {/* Icon-pin row — Status · Priority · Assignee · Start Date · Due Date */}
                                    <div className="flex flex-wrap items-center gap-1 pl-5">
                                      {/* STATUS pin */}
                                      <WOStatusPicker
                                        disabled={!isAdmin || !wo.permissions?.subtask}
                                        value={subStatus}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite(wo.id, "subtask");
                                          if (!canContinue()) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { status: val });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                          onUpdated?.();
                                        }}
                                        size="xs"
                                      />

                                      {/* PRIORITY pin */}
                                      <WOPriorityPicker
                                        disabled={!isAdmin || !wo.permissions?.subtask}
                                        value={subPriority}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite(wo.id, "subtask");
                                          if (!canContinue()) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { priority: val });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                          onUpdated?.();
                                        }}
                                        size="xs"
                                      />

                                      {/* ASSIGNEE pin */}
                                      <WOAssigneePicker
                                        disabled={!isAdmin || !wo.permissions?.subtask || !wo.permissions?.assign}
                                        value={effectiveAssignee}
                                        users={allUsers}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite(wo.id, "subtask", "assign");
                                          if (!canContinue()) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { assigned_to: val ?? 0 });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                          onUpdated?.();
                                        }}
                                        size="xs"
                                      />

                                      {/* Time */}
                                      <TaskDurationSelect
                                        disabled={!isAdmin || !wo.permissions?.subtask}
                                        value={sub.time_spent_minutes}
                                        onChange={async (minutes) => {
                                          const canContinue = beginWrite(wo.id, "subtask");
                                          if (!canContinue()) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { time_spent_minutes: minutes });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                          onUpdated?.();
                                        }}
                                        size="xs"
                                      />

                                      {/* Start Date */}
                                      <SubtaskDatePicker
                                        disabled={!isAdmin || !wo.permissions?.subtask}
                                        label="Start"
                                        value={sub.start_date}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite(wo.id, "subtask");
                                          if (!canContinue()) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { start_date: val });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                          onUpdated?.();
                                        }}
                                        size="xs"
                                      />

                                      {/* Due Date */}
                                      <SubtaskDatePicker
                                        disabled={!isAdmin || !wo.permissions?.subtask}
                                        label="Due"
                                        value={sub.deadline}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite(wo.id, "subtask");
                                          if (!canContinue()) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { deadline: val });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                          onUpdated?.();
                                        }}
                                        size="xs"
                                      />
                                    </div>
                                  </div>
                                );
                              })}
                              {subs.length > 6 && (
                                <div className="text-[10px] text-slate-400 dark:text-dark-text3 italic pt-0.5 pl-1">+{subs.length - 6} more…</div>
                              )}
                            </div>
                          )}

                          {/* Quick subtask add button with parent inheritance prompt */}
                          <div onClick={(e) => e.stopPropagation()} className="pt-1">
                            {addingSubtaskWoId === wo.id ? (
                              <div className="rounded-lg border border-indigo-500/30 bg-indigo-950/30 p-2 space-y-1.5">
                                <input
                                  type="text"
                                  value={newSubTitle}
                                  onChange={(e) => { if (beginWrite(wo.id, "subtask")()) setNewSubTitle(e.target.value); }}
                                  placeholder="Subtask title…"
                                  className="w-full text-[10px] bg-black/40 border border-white/15 rounded px-2 py-1 text-white outline-none"
                                  autoFocus
                                  onKeyDown={async (e) => {
                                    const canContinue = beginWrite(wo.id, "subtask");
                                    if (!canContinue()) return;
                                    if (e.key === "Enter" && newSubTitle.trim()) {
                                      const defaultAssignee = (() => {
                                        if (!wo.assignees || wo.assignees.length === 0) return null;
                                        const p = wo.assignees[0];
                                        if (p.id) return p.id;
                                        if (p.name) {
                                          const m = allUsers.find(u => u.username.toLowerCase().includes(p.name.toLowerCase()));
                                          if (m) return m.id;
                                        }
                                        return null;
                                      })();
                                      await api.workOrders.subtasks.create(wo.id, {
                                        title: newSubTitle.trim(),
                                        assigned_to: defaultAssignee,
                                        priority: wo.priority || "medium",
                                        status: "open",
                                        start_date: wo.created_at ? wo.created_at.slice(0, 10) : null,
                                        deadline: wo.deadline ? wo.deadline.slice(0, 10) : null,
                                      });
                                      if (!canContinue()) return;
                                      const updated = await api.workOrders.subtasks.list(wo.id);
                                      if (!canContinue()) return;
                                      setSubtaskCache((prev) => ({ ...prev, [wo.id]: updated }));
                                      setNewSubTitle("");
                                      setAddingSubtaskWoId(null);
                                      onUpdated?.();
                                    }
                                    if (e.key === "Escape") {
                                      setAddingSubtaskWoId(null);
                                      setNewSubTitle("");
                                    }
                                  }}
                                />
                                <div className="flex items-center justify-between text-[9px] text-indigo-300">
                                  <span>Press Enter to add</span>
                                  <button
                                    type="button"
                                    onClick={() => { setAddingSubtaskWoId(null); setNewSubTitle(""); }}
                                    className="text-dark-text3 hover:text-white"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!beginWrite(wo.id, "subtask")()) return;
                                  setAddingSubtaskWoId(wo.id);
                                  setNewSubTitle("");
                                }}
                                className="w-full flex items-center justify-center gap-1 py-1 rounded text-[10px] font-semibold text-indigo-700 dark:text-indigo-300 hover:text-indigo-900 dark:hover:text-indigo-200 bg-indigo-50 dark:bg-indigo-500/[0.06] hover:bg-indigo-100 dark:hover:bg-indigo-500/15 border border-dashed border-indigo-300 dark:border-indigo-500/25 transition-all"
                              >
                                <Plus size={10} /> Add subtask
                              </button>
                            )}
                          </div>
                        </fieldset>
                      )}

                      {/* Re-assign — admin only */}
                      {isAdmin && wo.permissions?.assign && (
                        <div className="px-3 pb-3 pt-2">
                          <button
                            onClick={e => { e.stopPropagation(); if (beginWrite(wo.id, "assign")()) setReAssignTarget(wo); }}
                            className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-[10px] font-medium text-indigo-300 hover:text-indigo-200 bg-indigo-500/[0.06] hover:bg-indigo-500/15 border border-indigo-500/15 hover:border-indigo-500/35 transition-all"
                          >
                            <UserCheck size={11} />
                            Re-assign to someone
                          </button>
                        </div>
                      )}
                    </div>
                  );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>

      {reAssignTarget && isAdmin && workOrders.find(wo => wo.id === reAssignTarget.id)?.permissions?.assign && (
        <ReAssignModal
          key={String(sourceKey) + ":" + reAssignTarget.id}
          canAssign={isAdmin && Boolean(workOrders.find(wo => wo.id === reAssignTarget.id)?.permissions?.assign)}
          workOrder={reAssignTarget}
          onClose={() => setReAssignTarget(null)}
          onSuccess={() => { if (!beginWrite(reAssignTarget.id, "assign")()) return; setReAssignTarget(null); onUpdated?.(); }}
        />
      )}
    </>
  );
}

