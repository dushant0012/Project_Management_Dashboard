import { PopupHeader } from "../ui/PopupHeader";
import React, { useState, useEffect, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { X, Clock, User, Download, Upload, Trash2, Calendar, Edit3, Check, X as XIcon, Image, FileText, FileSpreadsheet, File, AlertTriangle, Inbox, Archive, ArchiveRestore, Send, Trash2 as TrashIcon, MessageSquare, RefreshCw, Plus, Link, ExternalLink, ShoppingBag, Search, ChevronDown, Activity as ActivityIcon, Flag, CircleDashed, CheckCircle2, UserCheck, Loader2 } from "lucide-react";
import type { WorkOrderOut, AttachmentOut, ActivityOut, CommentOut, SubtaskOut, AdminUserOut } from "../../types/workOrders";
import { CustomDatePicker } from "../ui/CustomDatePicker";
import { PreviewLightbox } from "../ui/PreviewLightbox";
import { PageLoadError } from "../ui/PageLoader";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import { WOStatusPicker, WOPriorityPicker, WOAssigneePicker, SubtaskDatePicker } from "./WOSelectors";
import WorkOrderAssetPanels from "./WorkOrderAssetPanels";
import TaskDurationSelect from "./TaskDurationSelect";
import { useTheme } from "../../context/ThemeContext";
import { isPastDue, formatDateTiny, toLocalDateOnly } from "../../lib/dates";

// Shared column template so the subtask header and every row stay aligned.
// check | task | status | priority | assignee | plan | taken | start | due | delete
const SUBTASK_GRID = "grid grid-cols-[32px_minmax(150px,1fr)_112px_112px_150px_92px_92px_116px_116px_36px]";

const TASK_COMPLETION_TIME_OPTIONS = [
  { value: 0, label: "None / Unspecified" },
  { value: 5, label: "5 mins" },
  { value: 10, label: "10 mins" },
  { value: 15, label: "15 mins" },
  { value: 30, label: "30 mins" },
  { value: 45, label: "45 mins" },
  { value: 60, label: "1 hour" },
  { value: 120, label: "2 hours" },
  { value: 180, label: "3 hours" },
  { value: 240, label: "4 hours" },
  { value: 300, label: "5+ hours" },
];

function formatTaskCompletionTime(minutes?: number | null) {
  const value = Number(minutes || 0);
  const option = TASK_COMPLETION_TIME_OPTIONS.find(item => item.value === value);
  if (option) return option.label;
  if (!Number.isFinite(value) || value <= 0) return "None / Unspecified";
  if (value < 60) return `${value} mins`;
  const hours = value / 60;
  return `${Number.isInteger(hours) ? hours.toFixed(0) : hours.toFixed(1)}h`;
}

function formatActualCompletionTime(minutes?: number | null) {
  return Number(minutes || 0) > 0 ? formatTaskCompletionTime(minutes) : "-";
}

function TaskCompletionTimeSelect({
  value,
  onChange,
  disabled = false,
}: {
  value?: number | null;
  onChange: (minutes: number) => void | Promise<void>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const selectedValue = Number(value || 0);
  const selectedLabel = formatTaskCompletionTime(selectedValue);

  const positionMenu = () => {
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const menuHeight = 248;
    const menuWidth = Math.max(rect.width, 220);
    const top = window.innerHeight - rect.bottom < menuHeight + 8
      ? Math.max(8, rect.top - menuHeight - 6)
      : rect.bottom + 6;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - menuWidth - 8);
    setMenuStyle({ position: "fixed", top, left, width: menuWidth, zIndex: 1000 });
  };

  useEffect(() => {
    if (!open) return;
    positionMenu();

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("scroll", positionMenu, true);
    };
  }, [open]);

  const choose = (minutes: number) => {
    setOpen(false);
    void onChange(minutes);
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen(prev => !prev)}
        className="flex h-9 w-full items-center justify-between gap-3 rounded-lg border border-slate-300 bg-slate-50 px-3 text-left text-xs font-semibold text-slate-950 transition-colors hover:border-indigo-400 hover:bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/15 dark:bg-slate-900 dark:text-white dark:hover:border-indigo-500/50 dark:hover:bg-slate-800"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <Clock size={13} className="shrink-0 text-indigo-400" />
          <span className="truncate">{selectedLabel}</span>
        </span>
        <ChevronDown size={14} className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          style={menuStyle}
          className="overflow-hidden rounded-xl border border-slate-200 bg-white p-1 shadow-2xl shadow-slate-950/15 dark:border-white/10 dark:bg-slate-950 dark:shadow-black/40"
        >
          <div className="max-h-[240px] overflow-y-auto custom-scrollbar">
            {TASK_COMPLETION_TIME_OPTIONS.map(option => {
              const isSelected = option.value === selectedValue;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => choose(option.value)}
                  className={`flex h-8 w-full items-center justify-between gap-3 rounded-lg px-2.5 text-left text-xs font-semibold transition-colors ${
                    isSelected
                      ? "bg-indigo-500 text-white"
                      : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  }`}
                >
                  <span>{option.label}</span>
                  {isSelected && <Check size={13} className="shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

function ReadOnlyTakenTime({ value }: { value?: number | null }) {
  return (
    <div className="flex h-9 w-full items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-200">
      <Clock size={13} className="shrink-0 text-emerald-400" />
      <span className="truncate">{formatActualCompletionTime(value)}</span>
    </div>
  );
}

interface WorkOrderDetailProps {
  canEdit?: boolean;
  workOrderId: number;
  isAdmin: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

const STATUSES = [
  { id: "pending_approval", label: "Pending Approval", color: "bg-amber-500/20 text-amber-400 border-amber-500/30" },
  { id: "open", label: "Open", color: "bg-gray-500/20 text-gray-400 border-gray-500/30" },
  { id: "in_progress", label: "In Progress", color: "bg-blue-500/20 text-blue-400 border-blue-500/30" },
  { id: "on_hold", label: "On Hold", color: "bg-amber-500/20 text-amber-400 border-amber-500/30" },
  { id: "completed", label: "Completed", color: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30" },
];

const formatStatus = (s: string): string => {
  const map: Record<string, string> = {
    pending_approval: "Pending Approval",
    open: "Open",
    in_progress: "In Progress",
    on_hold: "On Hold",
    completed: "Completed",
    created: "Created",
    attachment_added: "Attachment Added",
    updated: "Updated"
  }
  return map[s] ?? s.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())
}

const getFileIcon = (filename: string, isLink = false) => {
  if (isLink) return <Link size={16} className="text-sky-400 mr-2 flex-shrink-0" />
  const ext = filename.split(".").pop()?.toLowerCase()
  if (["jpg", "jpeg", "png", "gif", "webp", "svg"].includes(ext ?? ""))
    return <Image size={16} className="text-blue-400 mr-2 flex-shrink-0" />
  if (["pdf"].includes(ext ?? ""))
    return <FileText size={16} className="text-red-400 mr-2 flex-shrink-0" />
  if (["doc", "docx"].includes(ext ?? ""))
    return <FileText size={16} className="text-blue-300 mr-2 flex-shrink-0" />
  if (["xls", "xlsx", "csv"].includes(ext ?? ""))
    return <FileSpreadsheet size={16} className="text-green-400 mr-2 flex-shrink-0" />
  return <File size={16} className="text-gray-400 mr-2 flex-shrink-0" />
}

const getAvatarColor = (name: string) => {
  const colors = [
    "bg-red-500/20 text-red-400 border-red-500/30",
    "bg-orange-500/20 text-orange-400 border-orange-500/30",
    "bg-amber-500/20 text-amber-400 border-amber-500/30",
    "bg-green-500/20 text-green-400 border-green-500/30",
    "bg-emerald-500/20 text-emerald-400 border-emerald-500/30",
    "bg-teal-500/20 text-teal-400 border-teal-500/30",
    "bg-cyan-500/20 text-cyan-400 border-cyan-500/30",
    "bg-blue-500/20 text-blue-400 border-blue-500/30",
    "bg-indigo-500/20 text-indigo-400 border-indigo-500/30",
    "bg-violet-500/20 text-violet-400 border-violet-500/30",
    "bg-purple-500/20 text-purple-400 border-purple-500/30",
    "bg-fuchsia-500/20 text-fuchsia-400 border-fuchsia-500/30",
    "bg-pink-500/20 text-pink-400 border-pink-500/30",
    "bg-rose-500/20 text-rose-400 border-rose-500/30"
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return colors[Math.abs(hash) % colors.length];
};

export default function WorkOrderDetail({ workOrderId, onClose, onUpdated, canEdit = true }: WorkOrderDetailProps) {
  const navigate = useNavigate();
  const { theme } = useTheme();
  const isLight = theme === "light";
  const [wo, setWo] = useState<WorkOrderOut | null>(null);
  const [isActive, setIsActive] = useState(false);
  const [attachments, setAttachments] = useState<AttachmentOut[]>([]);
  const [activity, setActivity] = useState<ActivityOut[]>([]);
  const [comments, setComments] = useState<CommentOut[]>([]);
  const [subtasks, setSubtasks] = useState<SubtaskOut[]>([]);
  const [allUsers, setAllUsers] = useState<AdminUserOut[]>([]);
  const [newComment, setNewComment] = useState("");
  const [newSubtask, setNewSubtask] = useState<string | null>(null);
  const [subtaskForm, setSubtaskForm] = useState<{
    title: string;
    assigned_to: number | null;
    priority: string;
    status: string;
    start_date: string;
    deadline: string;
  } | null>(null);
  const [submittingComment, setSubmittingComment] = useState(false);
  const [creatingSubtask, setCreatingSubtask] = useState(false);
  const [savingPendingReason, setSavingPendingReason] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [urlTitle, setUrlTitle] = useState("");

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Status update
  const [pendingStatus, setPendingStatus] = useState<string | null | undefined>(null);
  const [statusNote, setStatusNote] = useState("");
  const [updatingStatus, setUpdatingStatus] = useState(false);

  // Inline edit state (Admin only)
  const [editingField, setEditingField] = useState<"title" | "description" | null>(null);
  const [editValue, setEditValue] = useState("");

  const [showAllActivity, setShowAllActivity] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<AttachmentOut | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const currentUser = (() => {
    try {
      return JSON.parse(localStorage.getItem("tdo_user") || "null") as { id?: number; role?: string } | null;
    } catch {
      return null;
    }
  })();

  const isAdmin = currentUser?.role === "admin";
  const canUpdate = canEdit && Boolean(wo?.permissions?.update);
  const canUpdateStatus = canEdit && Boolean(wo?.permissions?.update_status);
  const canAssign = canEdit && Boolean(wo?.permissions?.assign);
  const canSubtask = canEdit && Boolean(wo?.permissions?.subtask);
  const canUpload = canEdit && Boolean(wo?.permissions?.upload);
  const canManage = canEdit && Boolean(wo?.permissions?.manage);
  const canComment = canEdit && Boolean(wo?.permissions?.comment);
  const canDeleteAttachment = canEdit && Boolean(wo?.permissions?.delete_attachment);
  const canEditWork = canUpdate || canUpdateStatus || canSubtask || canUpload;
  const sourceScope = useMemo(() => ({}), [workOrderId]);
  const liveSourceRef = useRef(sourceScope);
  liveSourceRef.current = sourceScope;
  const actionAccess = { canUpdate, canUpdateStatus, canSubtask, canUpload, canManage, canComment, canDeleteAttachment, canApprove: canEdit && isAdmin };
  type ActionScope = { source: object; allowed: boolean };
  const liveActionsRef = useRef<Partial<Record<keyof typeof actionAccess, ActionScope>>>({});
  const actionScopes = Object.fromEntries(Object.entries(actionAccess).map(([key, allowed]) => {
    const previous = liveActionsRef.current[key as keyof typeof actionAccess];
    return [key, previous?.source === sourceScope && previous.allowed === allowed ? previous : { source: sourceScope, allowed }];
  })) as Record<keyof typeof actionAccess, ActionScope>;
  liveActionsRef.current = actionScopes;
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const beginWrite = (capability: keyof typeof actionAccess) => {
    const scope = actionScopes[capability];
    return () => mountedRef.current && liveActionsRef.current[capability] === scope && scope.allowed;
  };
  const canRead = () => mountedRef.current && liveSourceRef.current === sourceScope;

  useEffect(() => {
    setSubmittingComment(false);
    setCreatingSubtask(false);
    setSavingPendingReason(false);
    setUpdatingStatus(false);
    setUploading(false);
    if (!canEdit) {
      setEditingField(null);
      setPendingStatus(null);
      setShowUrlInput(false);
      setSubtaskForm(null);
      setNewSubtask(null);
    }
  }, [canEdit, canUpdateStatus, canUpload, canComment, sourceScope]);

  useEffect(() => {
    const refresh = () => { setWo(null); void fetchData(); };
    window.addEventListener("tdo:access-updated", refresh);
    return () => {
      window.removeEventListener("tdo:access-updated", refresh);
    };
  }, [workOrderId]);

  const fetchData = async (canContinue: () => boolean = () => true) => {
    const canLoad = () => canRead() && canContinue();
    if (!canLoad()) return;
    setLoading(true);
    setLoadError(null);
    try {
      const w = await api.workOrders.get(workOrderId);
      if (!canLoad()) return;
      setWo(w);
      if (w.status === "pending_approval") {
        try {
          const det = await api.sop.getTaskDetails(w.title);
          if (!canLoad()) return;
          if (det) {
            setIsActive(!!det.is_active);
          }
        } catch (err) {
          if (!canLoad()) return;
          console.warn("Failed to load SOP details for work order", err);
        }
      }

      // Add to seen_work_orders and dispatch event to clear notification badge immediately
      try {
        let seen: number[] = [];
        try {
          seen = JSON.parse(localStorage.getItem("seen_work_orders") || "[]") as number[];
        } catch { }
        if (!seen.includes(workOrderId)) {
          seen.push(workOrderId);
          localStorage.setItem("seen_work_orders", JSON.stringify(seen));
          window.dispatchEvent(new Event("seen_work_orders_updated"));
        }
        api.notifications.markWorkOrderRead(workOrderId).catch(() => { });
      } catch (e) {
        console.error("Failed to mark notification as read:", e);
      }

    } catch (e) {
      if (!canLoad()) return;
      console.error("Failed to load work order:", e);
      setLoadError("We couldn't load this work order. Please try again.");
      setLoading(false);
      return;
    }

    try {
      const [a, act, comm, subs, usersList] = await Promise.all([
        api.workOrders.getAttachments(workOrderId).catch(err => { console.error("Attachments load error:", err); return []; }),
        api.workOrders.getActivity(workOrderId).catch(err => { console.error("Activity load error:", err); return []; }),
        api.workOrders.getComments(workOrderId).catch(err => { console.error("Comments load error:", err); return []; }),
        api.workOrders.subtasks.list(workOrderId).catch(err => { console.error("Subtasks load error:", err); return []; }),
        api.workOrders.assignees().catch(err => { console.error("Users load error:", err); return []; }),
      ]);
      if (!canLoad()) return;
      setAttachments(a);
      setActivity(act);
      setComments(comm);
      setSubtasks(subs);
      setAllUsers(usersList.filter(u => u.is_active));
    } catch (e) {
      if (!canLoad()) return;
      console.error("Failed to load non-critical work order details:", e);
    } finally {
      if (canLoad()) setLoading(false);
    }
  };

  const fetchActivityOnly = async (canContinue: () => boolean = () => true) => {
    if (!canRead() || !canContinue()) return;
    try {
      const act = await api.workOrders.getActivity(workOrderId);
      if (!canRead() || !canContinue()) return;
      setActivity(act);
    } catch (e) { }
  };

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchActivityOnly, 30000);
    return () => clearInterval(interval);
  }, [workOrderId]);

  // Modal open animation + cursor-tracked liquid-glass spotlight
  const [isOpen, setIsOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    requestAnimationFrame(() => setIsOpen(true));
  }, []);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = shellRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty("--wo-mx", `${e.clientX - r.left}px`);
    el.style.setProperty("--wo-my", `${e.clientY - r.top}px`);
  };

  const handleClose = () => {
    setIsOpen(false);
    setTimeout(onClose, 380); // Wait for 3D exit animation
  };

  const handleArchiveToggle = async () => {
    const canContinue = beginWrite("canManage");
    if (!canContinue()) return;
    if (!wo || !canManage) return;
    try {
      if (wo.is_archived) {
        await api.workOrders.unarchive(wo.id);
        if (!canContinue()) return;
      } else {
        await api.workOrders.archive(wo.id);
        if (!canContinue()) return;
      }
      onUpdated();
      fetchData(canContinue);
    } catch (e) {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't update the archive status. Please try again." });
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    const canContinue = beginWrite("canComment");
    if (!canContinue()) return;
    e.preventDefault();
    if (!newComment.trim() || !wo || !canComment) return;
    setSubmittingComment(true);
    try {
      const comm = await api.workOrders.postComment(wo.id, newComment.trim());
      if (!canContinue()) return;
      setComments(prev => [...prev, comm]);
      setNewComment("");
    } catch (e) {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't post the comment. Please try again." });
    } finally {
      if (canContinue()) setSubmittingComment(false);
    }
  };

  const handleDeleteComment = async (commentId: number) => {
    const canContinue = beginWrite("canComment");
    if (!canContinue()) return;
    if (!wo || !canComment) return;
    if (!confirm("Delete this comment?")) return;
    try {
      await api.workOrders.deleteComment(wo.id, commentId);
      if (!canContinue()) return;
      setComments(prev => prev.filter(c => c.id !== commentId));
    } catch (e) {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't delete the comment. Please try again." });
    }
  };

  // Header-chip quick edits — no note prompt, optimistic
  const handleQuickStatusChange = async (next: string) => {
    const canContinue = beginWrite("canUpdateStatus");
    if (!canContinue()) return;
    if (!wo || !canUpdateStatus || wo.status === next) return;
    const prev = wo.status;
    setWo({ ...wo, status: next });
    try {
      const updatedWorkOrder = await api.workOrders.updateStatus(wo.id, { status: next });
      if (!canContinue()) return;
      setWo(updatedWorkOrder);
      onUpdated();
      fetchActivityOnly(canContinue);
    } catch (e) {
      if (!canContinue()) return;
      setWo({ ...wo, status: prev });
      setNotice({ tone: "error", message: "We couldn't update the status. Please try again." });
    }
  };

  const handleQuickPriorityChange = async (next: string) => {
    const canContinue = beginWrite("canUpdate");
    if (!canContinue()) return;
    if (!wo || !canUpdate || wo.priority === next) return;
    const prev = wo.priority;
    setWo({ ...wo, priority: next });
    try {
      await api.workOrders.update(wo.id, { priority: next });
      if (!canContinue()) return;
      onUpdated();
    } catch (e) {
      if (!canContinue()) return;
      setWo({ ...wo, priority: prev });
      setNotice({ tone: "error", message: "We couldn't update the priority. Please try again." });
    }
  };

  const handleStatusConfirm = async () => {
    const canContinue = beginWrite("canUpdateStatus");
    if (!canContinue()) return;
    if (!pendingStatus || !wo || !canUpdateStatus) return;
    setUpdatingStatus(true);
    try {
      await api.workOrders.updateStatus(wo.id, { status: pendingStatus, note: statusNote || undefined });
      if (!canContinue()) return;
      setPendingStatus(null);
      setStatusNote("");
      onUpdated();
      fetchData(canContinue);
    } catch (e) {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't update the status. Please try again." });
    } finally {
      if (canContinue()) setUpdatingStatus(false);
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const canContinue = beginWrite("canUpload");
    if (!canContinue()) return;
    if (!canUpload || !e.target.files || e.target.files.length === 0) return;
    const file = e.target.files[0];
    const category = (isAdmin || wo?.created_by === currentUser?.id) ? "assigned" : "employee";
    setUploading(true);
    try {
      await api.workOrders.uploadAttachment(workOrderId, file, category);
      if (!canContinue()) return;
      const a = await api.workOrders.getAttachments(workOrderId);
      if (!canContinue()) return;
      setAttachments(a);
      onUpdated();
      setNotice({ tone: "success", message: "File uploaded successfully." });
    } catch (err) {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't upload that file. Please try again." });
    } finally {
      if (canContinue()) {
        setUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    }
  };

  const handleAddUrl = async () => {
    const canContinue = beginWrite("canUpload");
    if (!canContinue()) return;
    const url = urlInput.trim();
    if (!canUpload || !url) return;
    const category = (isAdmin || wo?.created_by === currentUser?.id) ? "assigned" : "employee";
    try {
      await api.workOrders.addAttachmentUrl(workOrderId, url, urlTitle.trim() || url, category);
      if (!canContinue()) return;
      const a = await api.workOrders.getAttachments(workOrderId);
      if (!canContinue()) return;
      setAttachments(a);
      setUrlInput("");
      setUrlTitle("");
      setShowUrlInput(false);
      onUpdated();
    } catch {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't add that link. Please try again." });
    }
  };

  const handleDeleteAttachment = async (attachmentId: number) => {
    const canContinue = beginWrite("canDeleteAttachment");
    if (!canContinue()) return;
    if (!canDeleteAttachment) return;
    if (!window.confirm("Delete this attachment?")) return;
    try {
      await api.workOrders.deleteAttachment(workOrderId, attachmentId);
      if (!canContinue()) return;
      setAttachments(prev => prev.filter(att => att.id !== attachmentId));
      onUpdated();
    } catch {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't delete that attachment. Please try again." });
    }
  };

  const reloadAttachments = async () => {
    if (!canRead()) return;
    try {
      const a = await api.workOrders.getAttachments(workOrderId);
      if (!canRead()) return;
      setAttachments(a);
      onUpdated();
    } catch (err) {
      console.warn("Failed to reload attachments", err);
    }
  };

  const handleDownload = async (url: string, filename: string) => {
    try {
      // Fetch as blob to bypass cross-origin download restrictions
      const response = await fetch(url);
      const blob = await response.blob();
      const objectUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(objectUrl);
    } catch (e) {
      console.error("Download failed", e);
      // Fallback
      window.open(url, '_blank');
    }
  };

  const handlePreview = (a: AttachmentOut) => {
    const ext = a.filename.split(".").pop()?.toLowerCase() || "";
    const url = a.file_path.startsWith("http") ? a.file_path : `${((import.meta as any).env.VITE_API_URL || "http://localhost:8000").replace(/\/$/, "")}/${a.file_path.replace(/^\//, "")}`;

    if (["jpg", "jpeg", "png", "gif", "webp", "svg", "mp4", "webm", "ogg", "mov"].includes(ext)) {
      setPreviewAttachment(a);
    } else if (["pdf"].includes(ext)) {
      window.open(url, "_blank");
    } else {
      handleDownload(url, a.filename);
    }
  };

  const saveInlineEdit = async (field: "title" | "description", val: string) => {
    const canContinue = beginWrite("canUpdate");
    if (!canContinue()) return;
    if (!canUpdate || !wo || val === wo[field]) {
      setEditingField(null);
      return;
    }
    try {
      await api.workOrders.update(wo.id, { [field]: val });
      if (!canContinue()) return;
      setWo({ ...wo, [field]: val });
      onUpdated();
    } catch (e) {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't save that change. Please try again." });
    } finally {
      if (canContinue()) setEditingField(null);
    }
  };

  const handleDeadlineChange = async (iso: string) => {
    const canContinue = beginWrite("canUpdate");
    if (!canContinue()) return;
    if (!canUpdate || !wo) return;
    const normalized = iso ? toLocalDateOnly(iso) : "";
    try {
      await api.workOrders.update(wo.id, { deadline: normalized || undefined });
      if (!canContinue()) return;
      setWo({ ...wo, deadline: normalized || null });
      onUpdated();
    } catch (err) {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't update the deadline. Please try again." });
    }
  };

  const formatFileSize = (bytes?: number) => {
    if (bytes == null) return "Unknown size";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };

  const statusInfo = STATUSES.find(s => s.id === (wo?.status || "open"));
  const subtaskPlanTimeTotal = subtasks.reduce((sum, subtask) => sum + Number(subtask.time_spent_minutes || 0), 0);
  const subtaskTakenTimeTotal = subtasks.reduce((sum, subtask) => sum + Number(subtask.actual_time_minutes || 0), 0);
  const plannedTimeValue = subtasks.length > 0 ? subtaskPlanTimeTotal : Number(wo?.time_spent_minutes || 0);
  const takenTimeValue = subtasks.length > 0 ? subtaskTakenTimeTotal : Number(wo?.actual_time_minutes || 0);

  const subtaskCompletedCount = subtasks.filter(subtask => subtask.is_completed || subtask.status === "completed").length;
  const subtaskTotalCount = subtasks.length;
  const subtaskPendingCount = Math.max(subtaskTotalCount - subtaskCompletedCount, 0);
  const subtaskPercent = subtaskTotalCount > 0 ? Math.round((subtaskCompletedCount / subtaskTotalCount) * 100) : 0;
  const taskTarget = Number(wo?.amount_target || 0);
  const taskCompleted = Number(wo?.amount_done || 0);
  const taskUnit = wo?.amount_unit || "units";
  const hasTaskTarget = taskTarget > 0;
  const taskMetricPending = hasTaskTarget ? Math.max(taskTarget - taskCompleted, 0) : 0;
  const taskMetricPercent = hasTaskTarget ? Math.max(0, Math.min(100, Math.round((taskCompleted / taskTarget) * 100))) : 0;

  const saveTaskTargetProgress = async (patch: { amount_target?: number; amount_done?: number; amount_unit?: string | null }) => {
    const canContinue = beginWrite("canUpdateStatus");
    if (!canContinue()) return;
    if (!wo || !canUpdateStatus) return;
    const nextTarget = patch.amount_target ?? Number(wo.amount_target || 0);
    const nextDone = patch.amount_done ?? Number(wo.amount_done || 0);
    const nextUnit = patch.amount_unit !== undefined ? patch.amount_unit : wo.amount_unit;
    const nextProgress = nextTarget > 0 ? Math.max(0, Math.min(100, Math.round((nextDone / nextTarget) * 100))) : 0;
    setWo({ ...wo, amount_target: nextTarget, amount_done: nextDone, amount_unit: nextUnit || null, progress_percent: nextProgress });
    await api.workOrders.updateStatus(wo.id, {
      status: wo.status,
      amount_target: nextTarget,
      amount_done: nextDone,
      amount_unit: nextUnit || null,
      progress_percent: nextProgress,
    });
    if (!canContinue()) return;
    onUpdated();
  };

  const toggleTaskDone = async (checked: boolean) => {
    const canContinue = beginWrite("canUpdateStatus");
    if (!canContinue()) return;
    if (!wo || !canUpdateStatus || updatingStatus) return;
    const nextStatus = checked ? "completed" : "open";
    setUpdatingStatus(true);
    try {
      const updatedWorkOrder = await api.workOrders.updateStatus(wo.id, { status: nextStatus });
      if (!canContinue()) return;
      setWo(updatedWorkOrder);
      onUpdated();
      fetchActivityOnly(canContinue);
    } catch (e) {
      if (!canContinue()) return;
      setNotice({ tone: "error", message: "We couldn't update the status. Please try again." });
    } finally {
      if (canContinue()) setUpdatingStatus(false);
    }
  };
  return createPortal((
    <>
      {/* Keyframes: aurora / shimmer / orb / edge-glow / chip fall / section rise / icon float / pulse-ring / heartbeat */}
      <style>{`
        @keyframes wo-aurora-rotate { to { transform: rotate(360deg); } }
        @keyframes wo-shimmer       { 0% { background-position: -200% 0; } 100% { background-position: 200% 0; } }
        @keyframes wo-orb-pulse     { 0%,100% { opacity: .35; transform: scale(1); } 50% { opacity: .55; transform: scale(1.08); } }
        @keyframes wo-edge-pulse    { 0%,100% { opacity: .5; filter: blur(0.5px); } 50% { opacity: 1; filter: blur(0px); } }
        @keyframes wo-chip-fall {
          0%   { opacity: 0; transform: translateY(-14px) rotate(-4deg) scale(0.9); }
          60%  { opacity: 1; transform: translateY(4px)   rotate(1.5deg) scale(1.02); }
          100% { opacity: 1; transform: translateY(0)     rotate(0)      scale(1); }
        }
        @keyframes wo-section-rise {
          from { opacity: 0; transform: translateY(12px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes wo-icon-float   { 0%,100% { transform: translateY(0) rotate(0); } 50% { transform: translateY(-2px) rotate(-3deg); } }
        @keyframes wo-pulse-ring   { 0% { box-shadow: 0 0 0 0 rgba(16,185,129,0.6); } 100% { box-shadow: 0 0 0 8px rgba(16,185,129,0); } }
        @keyframes wo-heartbeat    { 0%,100% { transform: scale(1); } 25% { transform: scale(1.15); } 50% { transform: scale(1); } 75% { transform: scale(1.08); } }
        @keyframes wo-gradient-drift { 0%,100% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } }

        .wo-chip-anim { animation: wo-chip-fall 520ms cubic-bezier(.34,1.56,.64,1) both; }
        .wo-section-anim { animation: wo-section-rise 500ms cubic-bezier(.2,.9,.3,1.1) both; }
        .wo-icon-float { animation: wo-icon-float 3s ease-in-out infinite; }
        .wo-pulse-ring { animation: wo-pulse-ring 1.8s ease-out infinite; }
        .wo-heartbeat { animation: wo-heartbeat 2.2s ease-in-out infinite; }
        .wo-gradient-drift {
          background-size: 200% 200%;
          animation: wo-gradient-drift 8s ease-in-out infinite;
        }

        /* Liquid-glass spotlight — follows the cursor via CSS vars set on the shell */
        .wo-spotlight::before {
          content: "";
          position: absolute; inset: 0;
          border-radius: inherit;
          background: radial-gradient(500px circle at var(--wo-mx, 50%) var(--wo-my, 50%), rgba(52,211,153,0.10), rgba(139,92,246,0.06) 25%, transparent 45%);
          pointer-events: none;
          transition: background 120ms linear;
          z-index: 1;
        }

        /* Section headers — small colored underline hover glow */
        .wo-section-head { position: relative; }
        .wo-section-head::after {
          content: ""; position: absolute; left: 0; bottom: -4px; height: 2px; width: 24px;
          background: linear-gradient(90deg, rgb(16,185,129), rgb(45,212,191), transparent);
          border-radius: 2px;
          transition: width 350ms cubic-bezier(.2,.9,.3,1.1);
        }
        .wo-section-head:hover::after { width: 60px; }
      `}</style>

      {/* Glass backdrop with vignette */}
      <div
        className={`fixed inset-0 z-[120] transition-opacity duration-300 ${isOpen ? "opacity-100" : "opacity-0"}`}
        onClick={handleClose}
      >
        <div className="absolute inset-0 bg-slate-900/25 backdrop-blur-md dark:bg-black/75" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_20%,rgba(15,23,42,0.18)_100%)] dark:bg-[radial-gradient(circle_at_center,transparent_20%,rgba(0,0,0,0.7)_100%)]" />
      </div>

      {/* Centered liquid-glass modal — spatial UI shell with 3D perspective */}
      <div className="fixed inset-0 z-[121] flex items-center justify-center p-3 sm:p-4 pointer-events-none" style={{ perspective: "1400px" }}>
        <div
          role="dialog"
          aria-modal="true"
          className={`pointer-events-auto relative w-full max-w-6xl h-[calc(100vh-4rem)] transition-all duration-500 ease-[cubic-bezier(.34,1.56,.64,1)]
            ${isOpen
              ? "opacity-100"
              : "opacity-0"
            }`}
          style={{
            transformStyle: "preserve-3d",
            transform: isOpen
              ? "rotateX(0deg) translateY(0) scale(1)"
              : "rotateX(18deg) translateY(60px) scale(0.94)",
            transformOrigin: "50% 100%",
          }}
        >
          {/* Rotating aurora conic-gradient border (mask trick) */}
          <div
            aria-hidden
            className="pointer-events-none absolute -inset-[1px] rounded-3xl overflow-hidden opacity-70"
          >
            <div
              className="absolute -inset-[100%]"
              style={{
                background: "conic-gradient(from 0deg, transparent 0%, rgba(16,185,129,0.65) 12%, rgba(45,212,191,0.65) 22%, rgba(56,189,248,0.6) 34%, rgba(139,92,246,0.6) 48%, rgba(217,70,239,0.55) 58%, transparent 68%, transparent 100%)",
                animation: "wo-aurora-rotate 8s linear infinite",
              }}
            />
          </div>

          {/* Inner glass shell — squircle radius + cursor spotlight, deeper base */}
          <div
            ref={shellRef}
            onMouseMove={handleMouseMove}
            className="wo-spotlight relative flex flex-col h-full rounded-3xl border border-slate-200 bg-white shadow-[0_25px_80px_rgba(15,23,42,0.18)] overflow-hidden dark:border-white/10 dark:bg-gradient-to-br dark:from-[#050914] dark:via-[#0a0f1e] dark:to-[#040a12] dark:backdrop-blur-2xl dark:shadow-[0_25px_80px_rgba(0,0,0,0.85)]"
          >
            {notice && <div role="status" className={`absolute left-1/2 top-3 z-[80] max-w-[calc(100%-7rem)] -translate-x-1/2 rounded-xl border px-4 py-2 text-xs font-semibold shadow-lg backdrop-blur ${notice.tone === "success" ? "border-emerald-300 bg-emerald-50/95 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/95 dark:text-emerald-200" : "border-red-300 bg-red-50/95 text-red-700 dark:border-red-500/30 dark:bg-red-950/95 dark:text-red-200"}`}>{notice.message}</div>}
            {/* Corner light orbs — deeper spatial depth (emerald + teal + violet) */}
            <div className="pointer-events-none absolute -top-24 -left-24 w-72 h-72 rounded-full bg-emerald-500/25 blur-3xl" style={{ animation: "wo-orb-pulse 6s ease-in-out infinite" }} />
            <div className="pointer-events-none absolute -bottom-24 -right-24 w-72 h-72 rounded-full bg-violet-600/25 blur-3xl" style={{ animation: "wo-orb-pulse 6s ease-in-out infinite 3s" }} />
            <div className="pointer-events-none absolute top-1/2 -right-32 w-56 h-56 rounded-full bg-teal-500/20 blur-3xl" style={{ animation: "wo-orb-pulse 8s ease-in-out infinite 1.5s" }} />
            <div className="pointer-events-none absolute -bottom-16 -left-24 w-64 h-64 rounded-full bg-cyan-600/15 blur-3xl" style={{ animation: "wo-orb-pulse 7s ease-in-out infinite 2s" }} />

            {/* Light-morphism edge highlights — greener, richer, more variety */}
            <div className="pointer-events-none absolute inset-x-0 top-0 h-px" style={{ background: "linear-gradient(90deg, transparent, rgba(16,185,129,0.95), rgba(45,212,191,0.95), rgba(103,232,249,0.9), rgba(167,139,250,0.9), transparent)", backgroundSize: "200% 100%", animation: "wo-shimmer 4s linear infinite" }} />
            <div className="pointer-events-none absolute inset-y-0 left-0 w-px" style={{ background: "linear-gradient(180deg, transparent, rgba(16,185,129,0.75), rgba(45,212,191,0.6), transparent)", animation: "wo-edge-pulse 5s ease-in-out infinite" }} />
            <div className="pointer-events-none absolute inset-y-0 right-0 w-px" style={{ background: "linear-gradient(180deg, transparent, rgba(167,139,250,0.65), rgba(232,121,249,0.6), transparent)", animation: "wo-edge-pulse 5s ease-in-out infinite 2.5s" }} />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px" style={{ background: "linear-gradient(90deg, transparent, rgba(45,212,191,0.8), rgba(103,232,249,0.75), rgba(16,185,129,0.75), transparent)", backgroundSize: "200% 100%", animation: "wo-shimmer 6s linear infinite reverse" }} />
            {!wo && <button type="button" onClick={handleClose} aria-label="Close work order" className="absolute right-4 top-4 z-20 grid h-8 w-8 place-items-center rounded-md border border-dark-border bg-dark-bg2 text-dark-text2 transition-colors hover:bg-dark-bg3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"><X size={16} /></button>}
            <PageLoadingBoundary name="work order" skeletonKey="work_orders:detail" contentOnly loading={loading && !wo} error={!wo && Boolean(loadError)} className="relative z-10 flex-1">
            {wo ? (
              <>
                {/* Header — title + chip strip (status, priority, assignee, links, start, due) */}
                <div className="relative z-10 pb-3.5 border-b border-slate-200 shrink-0 bg-gradient-to-b from-emerald-50 via-white to-white dark:border-white/10 dark:from-emerald-500/[0.05] dark:via-white/[0.02] dark:to-transparent">
                  {/* subtle chromatic underline */}
                  <div className="pointer-events-none absolute inset-x-6 bottom-0 h-px" style={{ background: "linear-gradient(90deg, transparent, rgba(167,139,250,0.5), rgba(232,121,249,0.5), transparent)" }} />
                  <PopupHeader crumbs={wo.display_id || "Work orders"} kind={<span className="tm-pillbtn">Work order</span>} title={<>
                      {editingField === "title" ? (
                        <input
                          type="text"
                          value={editValue}
                          onChange={e => setEditValue(e.target.value)}
                          onBlur={() => saveInlineEdit("title", editValue || "")}
                          onKeyDown={e => e.key === "Enter" && saveInlineEdit("title", editValue || "")}
                          className="tm-ttl-input"
                          autoFocus
                        />
                      ) : (
                        <h2
                          className={`wo-gradient-drift text-[17px] font-bold leading-snug flex items-center gap-2 tracking-tight text-slate-950 dark:bg-clip-text dark:text-transparent dark:bg-gradient-to-r dark:from-white dark:via-emerald-200 dark:to-cyan-200 drop-shadow-[0_0_16px_rgba(16,185,129,0.25)] ${canUpdate ? "cursor-pointer group" : ""}`}
                          onClick={() => {
                            if (canUpdate) {
                              setEditValue(wo.title || "");
                              setEditingField("title");
                            }
                          }}
                        >
                          <span className="truncate">{wo.title}</span>
                          {canUpdate && <Edit3 size={12} className="opacity-0 group-hover:opacity-100 text-dark-text3 transition-opacity shrink-0" />}
                        </h2>
                      )}
                  </>} review={{ kind: "work_order", label: "Work order" }} actions={<>
                      {canManage && (
                        <button
                          onClick={handleArchiveToggle}
                          className={`p-1.5 rounded-lg border border-slate-300 bg-white transition-all duration-200 hover:scale-110 active:scale-95 dark:border-white/10 dark:bg-transparent ${wo.is_archived ? "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 hover:shadow-[0_0_20px_rgba(52,211,153,0.4)]" : "text-slate-500 hover:text-amber-700 dark:bg-white/5 dark:text-dark-text3 dark:hover:text-amber-300 hover:bg-amber-500/15 hover:shadow-[0_0_20px_rgba(251,191,36,0.35)]"}`}
                          title={wo.is_archived ? "Unarchive" : "Archive"}
                        >
                          {wo.is_archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                        </button>
                      )}
                      {canEdit && isAdmin && wo.status === "pending_approval" && (
                        <>
                          {!isActive ? (
                            <button
                              type="button"
                              onClick={async () => {
                                const canContinue = beginWrite("canApprove");
                                if (!canContinue()) return;
                                try {
                                  if (!canEdit) return;
                                  await api.sop.toggleSopTaskActive({ sop_task_key: wo.title, is_active: true });
                                  if (!canContinue()) return;
                                  setIsActive(true);
                                } catch {
                                  if (!canContinue()) return;
                                  setNotice({ tone: "error", message: "We couldn't activate this SOP. Please try again." });
                                }
                              }}
                              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 shadow-sm transition-all mr-1"
                            >
                              ✓ Make Active
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={async () => {
                                const canContinue = beginWrite("canApprove");
                                if (!canContinue()) return;
                                try {
                                  if (!canEdit) return;
                                  await api.sop.toggleSopTaskActive({ sop_task_key: wo.title, is_active: false });
                                  if (!canContinue()) return;
                                  setIsActive(false);
                                } catch {
                                  if (!canContinue()) return;
                                  setNotice({ tone: "error", message: "We couldn't deactivate this SOP. Please try again." });
                                }
                              }}
                              className="rounded-lg bg-gray-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-gray-700 shadow-sm transition-all mr-1"
                            >
                              ✕ Make Inactive
                            </button>
                          )}
                        </>
                      )}
                      <button
                        onClick={handleClose}
                        className="p-1.5 bg-white border border-slate-300 text-slate-500 hover:bg-rose-50 hover:text-rose-700 dark:bg-white/5 dark:hover:bg-rose-500/20 dark:border-white/10 dark:text-dark-text3 dark:hover:text-rose-200 hover:border-rose-400/40 rounded-lg transition-all duration-200 hover:scale-110 active:scale-95 hover:shadow-[0_0_20px_rgba(244,63,94,0.4)] hover:rotate-90"
                        aria-label="Close (Esc)"
                      >
                        <X size={16} />
                      </button>
                  </>} />

                  {/* Colorful chip strip — glass pills with hover glow + staggered fall-in */}
                  <div className="mt-3 flex flex-wrap items-center gap-2 px-8">
                    {wo.display_id && (
                      <span className="wo-chip-anim px-2 py-1 rounded-full text-[10px] font-mono bg-white border border-slate-300 text-slate-950 shadow-sm dark:bg-slate-500/25 dark:border-slate-300/25 dark:text-slate-100 dark:backdrop-blur-md" style={{ animationDelay: "0ms" }}>
                        {wo.display_id}
                      </span>
                    )}
                    <div className="wo-chip-anim" style={{ animationDelay: "60ms" }}>
                      <WOStatusPicker key={String(canUpdateStatus)} value={wo.status} onChange={handleQuickStatusChange} disabled={!canUpdateStatus} variant="vivid" />
                    </div>
                    <div className="wo-chip-anim" style={{ animationDelay: "120ms" }}>
                      <WOPriorityPicker key={String(canUpdate)} value={wo.priority} onChange={handleQuickPriorityChange} disabled={!canUpdate} variant="vivid" />
                    </div>
                    {/* Assignee chip */}
                    {(wo.assignees || []).length > 0 ? (
                      <span className="wo-chip-anim group inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-400/35 dark:bg-violet-500/25 dark:text-violet-100 backdrop-blur-md hover:scale-[1.04] hover:ring-2 hover:ring-violet-400/50 hover:shadow-[0_0_20px_rgba(167,139,250,0.4)] transition-all duration-200 cursor-default" style={{ animationDelay: "180ms" }}>
                        <User size={11} className="drop-shadow-[0_0_4px_currentColor]" />
                        {(wo.assignees || []).map(a => a.name).join(", ")}
                      </span>
                    ) : (
                      <span className="wo-chip-anim inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] italic border border-white/10 bg-white/5 text-dark-text3" style={{ animationDelay: "180ms" }}>
                        <User size={11} /> Unassigned
                      </span>
                    )}
                    {/* Link chip — SEO / Product */}
                    {(() => {
                      if (wo.imported_from && wo.imported_from.startsWith("SEO:")) {
                        const seoMetric = wo.imported_from.substring(4);
                        const lowerMetric = seoMetric.toLowerCase();
                        const targetTab = lowerMetric.includes("collection") ? "collections"
                          : (lowerMetric.includes("audit") || lowerMetric.includes("issue")) ? "audit-report" : "overview";
                        return (
                          <button
                            type="button"
                            onClick={() => navigate(`/seo?tab=${targetTab}`)}
                            className="wo-chip-anim inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-sky-400/30 dark:bg-sky-500/15 dark:text-sky-100 backdrop-blur-md hover:scale-[1.06] hover:ring-2 hover:ring-sky-400/50 hover:shadow-[0_0_22px_rgba(56,189,248,0.35)] active:scale-95 transition-all duration-200"
                            style={{ animationDelay: "240ms" }}
                          >
                            <ExternalLink size={11} className="drop-shadow-[0_0_4px_currentColor]" /> Go to SEO Dashboard
                          </button>
                        );
                      }
                      const styleNumber = (() => {
                        if (wo.title) {
                          const m = wo.title.match(/Product\s*Task\s*:\s*([A-Za-z0-9_\-]+)/i);
                          if (m) return m[1];
                        }
                        if (wo.description) {
                          const m = wo.description.match(/Style\s*#\s*:\s*([A-Za-z0-9_\-]+)/i);
                          if (m) return m[1];
                        }
                        if (wo.imported_from && /^[A-Za-z0-9_\-]+$/.test(wo.imported_from)) return wo.imported_from;
                        return null;
                      })();
                      if (!styleNumber) return null;
                      return (
                        <button
                          type="button"
                          onClick={() => navigate(`/products?style=${encodeURIComponent(styleNumber)}`)}
                          className="wo-chip-anim inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-sky-400/30 dark:bg-sky-500/15 dark:text-sky-100 backdrop-blur-md hover:scale-[1.06] hover:ring-2 hover:ring-sky-400/50 hover:shadow-[0_0_22px_rgba(56,189,248,0.35)] active:scale-95 transition-all duration-200"
                          style={{ animationDelay: "240ms" }}
                        >
                          <ShoppingBag size={11} className="drop-shadow-[0_0_4px_currentColor]" /> Go to Product
                        </button>
                      );
                    })()}
                    {/* Start */}
                    <span className="wo-chip-anim inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-500/20 dark:text-emerald-100 backdrop-blur-md hover:scale-[1.04] hover:ring-2 hover:ring-emerald-400/50 hover:shadow-[0_0_20px_rgba(52,211,153,0.4)] transition-all duration-200 cursor-default" style={{ animationDelay: "300ms" }}>
                      <Calendar size={11} className="drop-shadow-[0_0_4px_currentColor]" />
                      Start {new Date(wo.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                    </span>
                    {/* Due */}
                    {wo.deadline ? (() => {
                      const overdue = isPastDue(wo.deadline) && wo.status !== "completed";
                      return (
                        <span
                          className={`wo-chip-anim inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border backdrop-blur-md transition-all duration-200 hover:scale-[1.04] cursor-default
                        ${overdue
                              ? "bg-gradient-to-br from-rose-500/35 via-pink-400/25 to-red-500/35 border-rose-300 text-rose-700 dark:border-rose-400/40 dark:text-rose-100 hover:ring-2 hover:ring-rose-400/60 hover:shadow-[0_0_22px_rgba(244,63,94,0.55)]"
                              : "bg-amber-50 dark:bg-rose-500/20 border-amber-200 text-amber-700 dark:border-rose-400/40 dark:text-rose-100 hover:ring-2 hover:ring-rose-400/50 hover:shadow-[0_0_20px_rgba(244,63,94,0.4)]"}`}
                          style={{ animationDelay: "360ms" }}
                        >
                          <Calendar size={11} className="drop-shadow-[0_0_4px_currentColor]" />
                          Due {formatDateTiny(wo.deadline)}
                          {overdue && <AlertTriangle size={11} className="animate-pulse" />}
                        </span>
                      );
                    })() : (
                      <span className="wo-chip-anim inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] italic border border-white/10 bg-white/5 text-dark-text3" style={{ animationDelay: "360ms" }}>
                        <Calendar size={11} /> No deadline
                      </span>
                    )}
                  </div>
                </div>

                {/* Scrollable Content — body order: Subtasks → Description → Attachments → Activity dropdown */}
                <div className="relative z-10 flex-1 overflow-y-auto px-5 py-4 space-y-4 custom-scrollbar bg-white dark:bg-transparent">

                  {/* ── ADMIN FULL VIEW ──────────────────────────────── */}
                  {canEditWork ? (
                  <>

                  {/* ── SUBTASK SHEET (top) ──────────────────────────── */}
                  {(() => {
                    const done = subtasks.filter(s => s.is_completed).length;
                    const total = subtasks.length;
                    const pct = total ? Math.round((done / total) * 100) : 0;
                    return (
                      <fieldset disabled={!canSubtask}
                        className={`wo-section-anim min-w-0 rounded-2xl p-3.5 ${isLight
                            ? "border border-slate-200 bg-white shadow-sm"
                            : "border border-white/10 bg-gradient-to-br from-emerald-500/[0.08] via-white/[0.02] to-teal-500/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                          }`}
                        style={{ animationDelay: "80ms" }}
                      >
                        <div className="flex items-center justify-between mb-2.5">
                          <div className="flex items-center gap-2">
                            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-500/30 to-teal-500/30 border border-emerald-400/30 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.35)]">
                              <Check size={13} className="wo-icon-float" />
                            </div>
                            <div>
                              <div className="text-[13px] font-bold text-slate-950 dark:text-white tracking-tight">Subtasks</div>
                              <div className="text-[10px] text-dark-text3">{done} of {total} complete</div>
                            </div>
                          </div>
                          <span className={`inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-gradient-to-br from-emerald-500/25 to-teal-500/25 px-2.5 py-1 text-[10px] font-bold text-emerald-100 tabular-nums shadow-[0_0_12px_rgba(16,185,129,0.35)] ${pct === 100 ? "wo-heartbeat" : ""}`}>
                            {pct}%
                          </span>
                        </div>


                        {/* Sheet: one row per subtask, attributes aligned in columns */}
                        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-black/20">
                          <div className="min-w-[980px]">
                            {/* Column headers */}
                            <div className={`${SUBTASK_GRID} items-center border-b border-slate-200 bg-slate-50 px-2 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-dark-text3`}>
                              <div />
                              <div className="px-1">Task</div>
                              <div className="px-1 text-center">Status</div>
                              <div className="px-1 text-center">Priority</div>
                              <div className="px-1 text-center">Assignee</div>
                              <div className="px-1 text-center">Plan</div>
                              <div className="px-1 text-center">Taken</div>
                              <div className="px-1 text-center">Start</div>
                              <div className="px-1 text-center">Due</div>
                              <div />
                            </div>

                            {subtasks.length === 0 && <p className="px-3 py-4 text-xs italic text-slate-500 dark:text-dark-text3">No subtasks yet</p>}
                            {subtasks.map(sub => {
                              const isOverdue = sub.deadline && !sub.is_completed && isPastDue(sub.deadline);
                              const subPriority = sub.priority || "medium";
                              const subStatus = sub.status || (sub.is_completed ? "completed" : "open");

                              return (
                                <div key={sub.id} className="border-b border-slate-200 last:border-b-0 dark:border-white/[0.05]">
                                  {/* Main Row */}
                                  <div className={`group ${SUBTASK_GRID} items-center px-2 py-1.5 transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.04] ${isOverdue ? "bg-rose-50 dark:bg-rose-500/[0.06]" : ""}`}>
                                    <div className="flex items-center justify-center">
                                      <button
                                        onClick={async () => {
                                          const canContinue = beginWrite("canSubtask");
                                          if (!canContinue()) return;
                                          const newComp = !sub.is_completed;
                                          const newSt = newComp ? "completed" : "open";
                                          if (!canSubtask) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { is_completed: newComp, status: newSt });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtasks(updated);

                                          const allDone = updated.length > 0 && updated.every(s => s.is_completed);
                                          let newWoStatus = wo.status;
                                          if (allDone) {
                                            newWoStatus = "completed";
                                          } else if (wo.status === "completed") {
                                            const anyDone = updated.some(s => s.is_completed);
                                            newWoStatus = anyDone ? "in_progress" : "open";
                                          }
                                          const canUpdateParent = beginWrite("canUpdateStatus");
                                          if (canUpdateParent() && newWoStatus !== wo.status) {
                                            await api.workOrders.updateStatus(wo.id, { status: newWoStatus });
                                            if (!canContinue() || !canUpdateParent()) return;
                                          }

                                          const updatedWo = await api.workOrders.get(wo.id);
                                          if (!canContinue()) return;
                                          setWo(updatedWo);
                                          onUpdated();
                                        }}
                                        className={`w-4 h-4 rounded-md border shrink-0 flex items-center justify-center transition-all ${sub.is_completed ? "bg-indigo-500 border-indigo-500 shadow-[0_0_10px_rgba(99,102,241,0.4)]" : "border-slate-300 hover:border-indigo-400 dark:border-white/20"}`}
                                        aria-label={sub.is_completed ? "Mark incomplete" : "Mark complete"}
                                      >
                                        {sub.is_completed && <Check size={10} className="text-white" />}
                                      </button>
                                    </div>

                                    <div className="min-w-0 px-1">
                                      <span className={`block truncate text-[13px] font-medium ${sub.is_completed ? "line-through text-slate-400 dark:text-dark-text3" : "text-slate-950 dark:text-white"}`} title={sub.title}>
                                        {sub.title}
                                      </span>
                                    </div>

                                    {/* Status */}
                                    <div className="flex justify-center px-1">
                                      <WOStatusPicker
                                        value={subStatus}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite("canSubtask");
                                          if (!canContinue()) return;
                                          if (!canSubtask) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { status: val });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtasks(updated);
                                          const updatedWo = await api.workOrders.get(wo.id);
                                          if (!canContinue()) return;
                                          setWo(updatedWo);
                                          onUpdated();
                                        }}
                                        variant="vivid"
                                        size="xs"
                                      />
                                    </div>

                                    {/* Priority */}
                                    <div className="flex justify-center px-1">
                                      <WOPriorityPicker
                                        value={subPriority}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite("canSubtask");
                                          if (!canContinue()) return;
                                          if (!canSubtask) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { priority: val });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtasks(updated);
                                          onUpdated();
                                        }}
                                        variant="vivid"
                                        size="xs"
                                      />
                                    </div>

                                    {/* Assignee */}
                                    <div className="flex justify-center px-1">
                                      <WOAssigneePicker
                                      disabled={!canAssign}
                                        value={sub.assigned_to || (wo.assignees && wo.assignees.length > 0 ? wo.assignees[0].id : null)}
                                        users={allUsers}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite("canSubtask");
                                          if (!canContinue()) return;
                                          if (!canSubtask) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { assigned_to: val ?? 0 });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtasks(updated);
                                          onUpdated();
                                        }}
                                        size="xs"
                                      />
                                    </div>

                                    {/* Planned Time */}
                                    <div className="flex justify-center px-1">
                                      <TaskDurationSelect
                                        value={sub.time_spent_minutes}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite("canSubtask");
                                          if (!canContinue()) return;
                                          setSubtasks(prev => prev.map(s => s.id === sub.id ? { ...s, time_spent_minutes: val } : s));
                                          if (!canSubtask) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { time_spent_minutes: val });
                                          if (!canContinue()) return;
                                          onUpdated();
                                        }}
                                        showIcon={false}
                                        size="xs"
                                      />
                                    </div>

                                    {/* Taken Time */}
                                    <div className="flex justify-center px-1">
                                      <span
                                        className="inline-flex h-6 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 text-[10px] font-semibold text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-200"
                                        title={`Taken: ${formatActualCompletionTime(sub.actual_time_minutes)}`}
                                      >
                                        <Clock size={10} className="shrink-0 text-emerald-400" />
                                        {formatActualCompletionTime(sub.actual_time_minutes)}
                                      </span>
                                    </div>

                                    {/* Start */}
                                    <div className="flex justify-center px-1">
                                      <SubtaskDatePicker
                                        label="Start"
                                        value={sub.start_date}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite("canSubtask");
                                          if (!canContinue()) return;
                                          if (!canSubtask) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { start_date: val });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtasks(updated);
                                          onUpdated();
                                        }}
                                        size="xs"
                                      />
                                    </div>

                                    {/* Due */}
                                    <div className="flex justify-center px-1">
                                      <SubtaskDatePicker
                                        label="Due"
                                        value={sub.deadline}
                                        onChange={async (val) => {
                                          const canContinue = beginWrite("canSubtask");
                                          if (!canContinue()) return;
                                          if (!canSubtask) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { deadline: val });
                                          if (!canContinue()) return;
                                          const updated = await api.workOrders.subtasks.list(wo.id);
                                          if (!canContinue()) return;
                                          setSubtasks(updated);
                                          onUpdated();
                                        }}
                                        size="xs"
                                      />
                                    </div>

                                    {/* Delete */}
                                    <div className="flex justify-center">
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const canContinue = beginWrite("canSubtask");
                                          if (!canContinue()) return;
                                          try {
                                            if (!canSubtask) return;
                                            await api.workOrders.subtasks.delete(wo.id, sub.id);
                                            if (!canContinue()) return;
                                            setSubtasks(prev => prev.filter(s => s.id !== sub.id));
                                            onUpdated();
                                          } catch (err) {
                                            if (!canContinue()) return;
                                            console.error("Failed to delete subtask:", err);
                                          }
                                        }}
                                        className="p-1 text-dark-text3 hover:text-rose-400 transition-colors opacity-0 group-hover:opacity-100 cursor-pointer rounded"
                                        title="Delete subtask"
                                      >
                                        <Trash2 size={13} />
                                      </button>
                                    </div>
                                  </div>

                                  {/* Subtask Pending Reason sub-row */}
                                  <div className="flex flex-wrap gap-4 items-center px-10 py-1.5 bg-slate-50/50 dark:bg-black/10 border-t border-slate-100 dark:border-white/[0.02]">
                                    <div className="flex-1 flex items-center gap-1.5 min-w-[200px]">
                                      <span className="text-[10px] text-dark-text3 uppercase font-semibold">Pending Note:</span>
                                      <input
                                        type="text"
                                        value={sub.pending_reason || ""}
                                        placeholder="Add note if not completed..."
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          setSubtasks(prev => prev.map(s => s.id === sub.id ? { ...s, pending_reason: val } : s));
                                        }}
                                        onBlur={async (e) => {
                                          const canContinue = beginWrite("canSubtask");
                                          if (!canContinue()) return;
                                          if (!canSubtask) return;
                                          await api.workOrders.subtasks.update(wo.id, sub.id, { pending_reason: e.target.value });
                                          if (!canContinue()) return;
                                          onUpdated();
                                        }}
                                        className="flex-1 bg-white border border-slate-300 dark:bg-black/40 dark:border-white/15 text-slate-950 dark:text-white text-[10px] rounded px-2 py-0.5 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                      />
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        {/* Add subtask section with parent inheritance */}
                        <div className="mt-3">
                          {subtaskForm !== null ? (
                            <div className={`rounded-xl p-3 space-y-2.5 shadow-lg ${isLight
                                ? "border border-indigo-300 bg-white"
                                : "border border-indigo-500/30 bg-indigo-950/20"
                              }`}>
                              <div className={`flex items-center justify-between text-xs font-semibold ${isLight ? "text-indigo-700" : "text-indigo-200"}`}>
                                <span>New Subtask</span>
                              </div>

                              <input
                                type="text"
                                value={subtaskForm.title}
                                onChange={e => setSubtaskForm({ ...subtaskForm, title: e.target.value })}
                                onKeyDown={async e => {
                                  if (e.key === "Escape") setSubtaskForm(null);
                                }}
                                placeholder="Subtask title…"
                                className={`input-field w-full text-xs py-1.5 ${isLight
                                    ? "bg-white border-slate-300 text-slate-950"
                                    : "bg-black/40 border-white/15 text-white"
                                  }`}
                                autoFocus
                              />

                              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                                {/* Assignee */}
                                <div>
                                  <label className="block text-[10px] font-medium text-dark-text3 mb-1">Assigned To</label>
                                  <WOAssigneePicker
                                      disabled={!canAssign}
                                    value={subtaskForm.assigned_to}
                                    users={allUsers}
                                    onChange={val => setSubtaskForm({ ...subtaskForm, assigned_to: val })}
                                  />
                                </div>

                                {/* Priority */}
                                <div>
                                  <label className="block text-[10px] font-medium text-dark-text3 mb-1">Priority</label>
                                  <WOPriorityPicker
                                    value={subtaskForm.priority}
                                    onChange={val => setSubtaskForm({ ...subtaskForm, priority: val })}
                                    variant="vivid"
                                  />
                                </div>

                                {/* Status */}
                                <div>
                                  <label className="block text-[10px] font-medium text-dark-text3 mb-1">Status</label>
                                  <WOStatusPicker
                                    value={subtaskForm.status}
                                    onChange={val => setSubtaskForm({ ...subtaskForm, status: val })}
                                    variant="vivid"
                                  />
                                </div>

                                {/* Start Date */}
                                <div>
                                  <label className="block text-[10px] font-medium text-dark-text3 mb-1">Start Date</label>
                                  <SubtaskDatePicker
                                    label="Start"
                                    value={subtaskForm.start_date}
                                    onChange={val => setSubtaskForm({ ...subtaskForm, start_date: val || "" })}
                                  />
                                </div>

                                {/* Due Date */}
                                <div>
                                  <label className="block text-[10px] font-medium text-dark-text3 mb-1">Due Date</label>
                                  <SubtaskDatePicker
                                    label="Due"
                                    value={subtaskForm.deadline}
                                    onChange={val => setSubtaskForm({ ...subtaskForm, deadline: val || "" })}
                                  />
                                </div>
                              </div>

                              <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={creatingSubtask}
                                  onClick={() => setSubtaskForm(null)}
                                  className="px-3 py-1 text-xs rounded-md border border-slate-300 hover:bg-slate-100 text-slate-700 transition-all dark:border-white/10 dark:hover:bg-white/5 dark:text-dark-text2"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={creatingSubtask || !subtaskForm.title.trim()}
                                  onClick={async () => {
                                    const canContinue = beginWrite("canSubtask");
                                    if (!canContinue()) return;
                                    if (!subtaskForm.title.trim()) return;
                                    if (!canSubtask) return;
                                    setCreatingSubtask(true);
                                    try {
                                      await api.workOrders.subtasks.create(wo.id, {
                                        title: subtaskForm.title.trim(),
                                        assigned_to: subtaskForm.assigned_to,
                                        priority: subtaskForm.priority,
                                        status: subtaskForm.status,
                                        start_date: subtaskForm.start_date || null,
                                        deadline: subtaskForm.deadline || null,
                                      });
                                      if (!canContinue()) return;
                                      const [updated, updatedWo] = await Promise.all([
                                        api.workOrders.subtasks.list(wo.id),
                                        api.workOrders.get(wo.id),
                                      ]);
                                      if (!canContinue()) return;
                                      setSubtasks(updated);
                                      setWo(updatedWo);
                                      setSubtaskForm(null);
                                      onUpdated();
                                      setNotice({ tone: "success", message: "Subtask created." });
                                    } catch {
                                      if (canContinue()) setNotice({ tone: "error", message: "We couldn't create the subtask. Please try again." });
                                    } finally {
                                      if (canContinue()) setCreatingSubtask(false);
                                    }
                                  }}
                                  className="inline-flex min-w-28 items-center justify-center gap-1.5 px-3 py-1 text-xs rounded-md bg-gradient-to-r from-indigo-500 to-violet-600 hover:from-indigo-600 hover:to-violet-700 font-medium !text-white shadow-md disabled:opacity-50 transition-all [&_*]:!text-white"
                                >
                                  {creatingSubtask && <Loader2 size={13} className="animate-spin" />}
                                  {creatingSubtask ? "Creating subtask..." : "Create Subtask"}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              onClick={() => {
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
                                const defaultPriority = wo.priority || "medium";
                                const defaultStartDate = wo.created_at ? wo.created_at.slice(0, 10) : new Date().toISOString().slice(0, 10);
                                const defaultDeadline = wo.deadline ? wo.deadline.slice(0, 10) : "";
                                setSubtaskForm({
                                  title: "",
                                  assigned_to: canAssign ? defaultAssignee : null,
                                  priority: defaultPriority,
                                  status: "open",
                                  start_date: defaultStartDate,
                                  deadline: defaultDeadline,
                                });
                              }}
                              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-indigo-300 bg-white px-2.5 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:border-indigo-500 hover:bg-indigo-50 dark:border-indigo-500/30 dark:bg-indigo-500/[0.06] dark:text-indigo-300 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-200"
                            >
                              <Plus size={14} /> Add Subtask
                            </button>
                          )}
                        </div>
                      </fieldset>
                    );
                  })()}

                  {/* Description */}
                  <div className="wo-section-anim space-y-2" style={{ animationDelay: "160ms" }}>
                    <h3 className="wo-section-head text-[11px] font-bold text-emerald-700 dark:text-emerald-200/90 uppercase tracking-[0.14em] flex items-center gap-2 cursor-default">
                      <span className="inline-block h-1 w-1 rounded-full bg-emerald-400 shadow-[0_0_6px_currentColor]" />
                      Description
                      {canUpdate && editingField !== "description" && (
                        <button
                          onClick={() => { setEditValue(wo.description || ""); setEditingField("description"); }}
                          className="text-dark-text3 hover:text-emerald-300 transition-colors p-0.5 hover:scale-110 active:scale-95"
                        >
                          <Edit3 size={11} />
                        </button>
                      )}
                    </h3>
                    {editingField === "description" ? (
                      <div className="space-y-2">
                        <textarea
                          value={editValue}
                          onChange={e => setEditValue(e.target.value)}
                          className="input-field w-full min-h-[140px] max-h-[240px] resize-y text-sm"
                          autoFocus
                        />
                        <div className="flex gap-2">
                          <button onClick={() => saveInlineEdit("description", editValue)} className="btn-primary text-xs py-1">Save</button>
                          <button onClick={() => setEditingField(null)} className="btn-secondary text-xs py-1">Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div
                        className={`text-sm text-dark-text leading-relaxed whitespace-pre-wrap rounded-xl p-3.5 max-h-[160px] overflow-y-auto custom-scrollbar backdrop-blur-sm transition-all duration-200 ${isLight
                            ? "bg-white border border-slate-200 shadow-sm"
                            : "bg-gradient-to-br from-white/[0.04] via-white/[0.02] to-transparent border border-white/10"
                          } ${canUpdate ? "cursor-pointer hover:border-indigo-400/40 hover:shadow-[0_0_25px_rgba(99,102,241,0.2)]" : ""}`}
                        onClick={() => canUpdate && !editingField && (() => { setEditValue(wo.description || ""); setEditingField("description"); })()}
                      >
                        {wo.description || <span className="text-dark-text3 italic">No description provided.</span>}
                      </div>
                    )}
                  </div>

                  {/* Task Completion Tracking Details (Time Spent and Pending Notes) */}
                  <div className="wo-section-anim space-y-3 rounded-2xl p-3.5 border border-slate-200 bg-white dark:border-white/10 dark:bg-black/20" style={{ animationDelay: "200ms" }}>
                    <h3 className="wo-section-head text-[11px] font-bold text-indigo-700 dark:text-indigo-200/90 uppercase tracking-[0.14em] flex items-center gap-2 cursor-default">
                      <span className="inline-block h-1 w-1 rounded-full bg-indigo-400 shadow-[0_0_6px_currentColor]" />
                      Task Completion Tracking
                    </h3>

                    <div className="rounded-2xl border border-emerald-300/70 bg-gradient-to-br from-emerald-50 via-white to-cyan-50 p-3 shadow-sm dark:border-emerald-500/30 dark:from-emerald-500/10 dark:via-white/[0.03] dark:to-cyan-500/10">
                      <div className={`mb-3 grid grid-cols-1 gap-3 ${hasTaskTarget || subtaskTotalCount > 0 ? "xl:grid-cols-[minmax(240px,320px)_minmax(240px,1fr)_auto]" : "xl:grid-cols-[minmax(240px,1fr)_auto]"} xl:items-end`}>
                        <div className="min-w-0 space-y-2">
                          {hasTaskTarget && (
                            <div>
                              <div className="text-[10px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-200">Target Work</div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-bold text-slate-600 dark:text-dark-text2">
                                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-200">Completed {taskCompleted}</span>
                                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600 dark:bg-dark-bg3 dark:text-dark-text2">Target {taskTarget} {taskUnit}</span>
                                <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-amber-700 dark:text-amber-200">Pending {taskMetricPending}</span>
                              </div>
                            </div>
                          )}
                          {subtaskTotalCount > 0 && (
                            <div>
                              <div className="text-[10px] font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-200">Subtasks</div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-bold text-slate-600 dark:text-dark-text2">
                                <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-indigo-700 dark:text-indigo-200">Done {subtaskCompletedCount}/{subtaskTotalCount}</span>
                                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600 dark:bg-dark-bg3 dark:text-dark-text2">{subtaskPercent}%</span>
                                <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-amber-700 dark:text-amber-200">Pending {subtaskPendingCount}</span>
                              </div>
                            </div>
                          )}
                          {!hasTaskTarget && subtaskTotalCount === 0 && (
                            <div>
                              <div className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-dark-text3">Tracking</div>
                              <div className="mt-1 text-[10px] font-bold text-slate-500 dark:text-dark-text3">No target or subtasks yet</div>
                            </div>
                          )}
                        </div>
                        {(hasTaskTarget || subtaskTotalCount > 0) && (
                          <div className="min-w-[220px]">
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-dark-text3">{hasTaskTarget ? "Target Progress" : "Subtask Progress"}</span>
                              <span className={`text-[11px] font-black ${hasTaskTarget ? "text-emerald-700 dark:text-emerald-200" : "text-indigo-700 dark:text-indigo-200"}`}>{hasTaskTarget ? `${taskMetricPercent}%` : `${subtaskPercent}%`}</span>
                            </div>
                            <div className="h-2.5 overflow-hidden rounded-full bg-white ring-1 ring-emerald-100 dark:bg-dark-bg dark:ring-white/10">
                              <div className={`h-full rounded-full bg-gradient-to-r ${hasTaskTarget ? "from-emerald-500 to-cyan-400" : "from-indigo-500 to-cyan-400"} transition-all`} style={{ width: `${hasTaskTarget ? taskMetricPercent : subtaskPercent}%` }} />
                            </div>
                          </div>
                        )}
                        <label title="Mark task done" aria-label="Mark task done" className="inline-flex h-9 w-11 cursor-pointer items-center justify-center rounded-lg border border-emerald-400/60 bg-white text-emerald-700 shadow-sm transition-colors hover:bg-emerald-50 dark:border-emerald-500/35 dark:bg-dark-bg dark:text-emerald-200 dark:hover:bg-emerald-500/10">
                          <input
                            type="checkbox"
                            checked={wo.status === "completed"}
                            disabled={!canUpdateStatus || updatingStatus}
                            onChange={event => toggleTaskDone(event.target.checked)}
                            className="h-4 w-4 rounded border-emerald-300 text-emerald-600 focus:ring-0 focus:ring-offset-0"
                          />
                        </label>
                      </div>

                      <div className={`grid grid-cols-1 gap-2 md:grid-cols-2 ${hasTaskTarget ? "xl:grid-cols-5" : "xl:grid-cols-2"}`}>
                        <div className="min-w-0">
                          <label className="mb-1 block truncate text-[10px] font-bold uppercase text-slate-500 dark:text-dark-text3">Planned time</label>
                          <TaskCompletionTimeSelect
                            value={plannedTimeValue}
                            disabled={!canUpdateStatus || subtasks.length > 0}
                            onChange={async (val) => {
                              const canContinue = beginWrite("canUpdateStatus");
                              if (!canContinue()) return;
                              if (!canUpdateStatus) return;
                              setWo({ ...wo, time_spent_minutes: val });
                              await api.workOrders.updateStatus(wo.id, { status: wo.status, time_spent_minutes: val });
                              if (!canContinue()) return;
                              onUpdated();
                            }}
                          />
                        </div>
                        <div className="min-w-0">
                          <label className="mb-1 block truncate text-[10px] font-bold uppercase text-slate-500 dark:text-dark-text3">Taken time</label>
                          <ReadOnlyTakenTime value={takenTimeValue} />
                        </div>
                        {hasTaskTarget && (
                          <>
                            <label className="min-w-0">
                              <span className="mb-1 block truncate text-[10px] font-bold uppercase text-slate-500 dark:text-dark-text3">Unit</span>
                              <input type="text" value={taskUnit} disabled={!canUpdateStatus} onChange={e => saveTaskTargetProgress({ amount_unit: e.target.value || null })} className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-950 outline-none focus:border-emerald-500 dark:border-white/15 dark:bg-black/40 dark:text-white" />
                            </label>
                            <label className="min-w-0">
                              <span className="mb-1 block truncate text-[10px] font-bold uppercase text-slate-500 dark:text-dark-text3">Completed Count</span>
                              <input type="number" min="0" value={taskCompleted} disabled={!canUpdateStatus} onChange={e => saveTaskTargetProgress({ amount_done: Number(e.target.value) || 0 })} className="h-9 w-full rounded-lg border border-emerald-400 bg-white px-3 text-xs font-bold text-slate-950 outline-none focus:border-emerald-500 dark:border-emerald-500/50 dark:bg-black/40 dark:text-white" />
                            </label>
                            <label className="min-w-0">
                              <span className="mb-1 block truncate text-[10px] font-bold uppercase text-slate-500 dark:text-dark-text3">Target Count</span>
                              <input type="number" min="0" value={taskTarget} disabled={!canUpdateStatus} onChange={e => saveTaskTargetProgress({ amount_target: Number(e.target.value) || 0 })} className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-950 outline-none focus:border-emerald-500 dark:border-white/15 dark:bg-black/40 dark:text-white" />
                            </label>
                          </>
                        )}
                      </div>

                      {(subtasks.length > 0 || wo.status !== "completed") && (
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] font-medium text-dark-text3">
                          {subtasks.length > 0 && <span>Planned and taken time calculated from {subtasks.length} subtask{subtasks.length === 1 ? "" : "s"}.</span>}
                          {subtasks.length === 0 && <span>Taken time is calculated when task is marked completed.</span>}
                        </div>
                      )}
                    </div>

                    <div className="pt-1">
                      <label className="block text-[10px] font-medium text-dark-text3 uppercase mb-1">Pending Notes / Reason if not complete:</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={wo.pending_reason || ""}
                          disabled={!canUpdateStatus || savingPendingReason}
                          placeholder="Why this task is pending or delayed..."
                          onChange={(e) => setWo({ ...wo, pending_reason: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.currentTarget.nextElementSibling instanceof HTMLButtonElement && e.currentTarget.nextElementSibling.click();
                          }}
                          className="min-w-0 flex-1 bg-slate-50 border border-slate-300 dark:bg-black/40 dark:border-white/15 text-slate-950 dark:text-white text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                        />
                        <button
                          type="button"
                          disabled={!canUpdateStatus || savingPendingReason}
                          onClick={async () => {
                          const canContinue = beginWrite("canUpdateStatus");
                          if (!canContinue()) return;
                          if (!canUpdateStatus) return;
                          setSavingPendingReason(true);
                          try {
                            await api.workOrders.updateStatus(wo.id, { status: wo.status, pending_reason: wo.pending_reason || "" });
                            if (!canContinue()) return;
                            onUpdated();
                            setNotice({ tone: "success", message: "Pending note saved." });
                          } catch {
                            if (canContinue()) setNotice({ tone: "error", message: "We couldn't save the pending note. Please try again." });
                          } finally {
                            if (canContinue()) setSavingPendingReason(false);
                          }
                        }}
                          className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {savingPendingReason && <Loader2 size={13} className="animate-spin" />}
                          {savingPendingReason ? "Saving..." : "Save note"}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Attachments — two-panel assign/employee asset manager */}
                  <div className="wo-section-anim" style={{ animationDelay: "240ms" }}>
                    <WorkOrderAssetPanels
                      key={`${canUpload}-${canDeleteAttachment}`}
                      workOrderId={workOrderId}
                      attachments={attachments}
                      isAdmin={isAdmin || currentUser?.role === "manager"}
                      canUpload={canUpload}
                      canDeleteAttachments={canDeleteAttachment}
                      isCreator={wo.created_by === currentUser?.id}
                      allowEmployeeUpload={wo.status !== "completed"}
                      onReload={reloadAttachments}
                    />
                  </div>



                  {/* Activity Log — collapsed dropdown */}
                  <div
                    className={`wo-section-anim rounded-xl overflow-hidden transition-all duration-300 ${isLight
                        ? "border border-slate-200 bg-white shadow-sm"
                        : "border border-white/10 bg-gradient-to-br from-emerald-500/[0.06] via-white/[0.02] to-cyan-500/[0.05]"
                      } ${showAllActivity ? "shadow-[0_0_30px_rgba(16,185,129,0.2)]" : ""}`}
                    style={{ animationDelay: "320ms" }}
                  >
                    <button
                      type="button"
                      onClick={() => setShowAllActivity(v => !v)}
                      aria-expanded={showAllActivity}
                      aria-controls="wo-activity-panel"
                      className="w-full flex items-center gap-2 px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-[0.14em] hover:bg-slate-100 dark:hover:bg-white/[0.05] transition-all duration-200 group"
                    >
                      <span className="relative flex h-2 w-2">
                        <span className="wo-pulse-ring absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-90" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_6px_currentColor]" />
                      </span>
                      <ActivityIcon size={13} className="text-emerald-300 drop-shadow-[0_0_8px_rgba(16,185,129,0.6)] group-hover:scale-110 group-hover:rotate-6 transition-transform" />
                      <span className="text-emerald-700 dark:bg-clip-text dark:text-transparent dark:bg-gradient-to-r dark:from-emerald-200 dark:via-teal-200 dark:to-cyan-200">Activity Log</span>
                      <span className="ml-1 rounded-full bg-gradient-to-br from-emerald-500/30 to-cyan-500/30 border border-emerald-400/40 px-1.5 py-px text-[10px] text-emerald-50 shadow-[0_0_10px_rgba(16,185,129,0.4)] tabular-nums">{activity.length}</span>
                      <ChevronDown size={13} className={`ml-auto transition-transform duration-300 text-emerald-300 ${showAllActivity ? "rotate-180" : ""}`} />
                    </button>
                    {showAllActivity && (
                      <div id="wo-activity-panel" className="border-t border-slate-200 p-4 dark:border-white/5 max-h-72 overflow-y-auto custom-scrollbar">
                        {activity.length === 0 ? (
                          <p className="text-sm text-dark-text3 italic text-center py-4">No activity recorded.</p>
                        ) : (
                          <ol className="space-y-2.5">
                            {activity.map(act => (
                              <li key={act.id} className="relative pl-6">
                                <span className="absolute left-1 top-1.5 w-2 h-2 rounded-full bg-indigo-500 ring-2 ring-indigo-500/20" />
                                <div className="text-[12px] leading-snug">
                                  <span className="font-semibold text-dark-text">{act.user_name}</span>{" "}
                                  <span className="text-dark-text3">
                                    {act.action === "status_change" && (<>changed status from <span className="text-dark-text2">{formatStatus(act.old_value || "")}</span> → <span className="text-dark-text">{formatStatus(act.new_value || "")}</span></>)}
                                    {act.action === "created" && "created the work order"}
                                    {act.action === "updated" && "updated work order details"}
                                    {act.action === "attachment_added" && (<>attached <span className="text-dark-text2">{act.new_value}</span></>)}
                                  </span>
                                </div>
                                <div className="text-[10px] text-dark-text3 mt-0.5 flex items-center gap-1"><Clock size={9} /> {new Date(act.timestamp).toLocaleString()}</div>
                                {act.note && <div className="mt-1.5 text-[11px] italic text-dark-text2 border-l-2 border-indigo-500/30 pl-2">"{act.note}"</div>}
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>
                    )}
                  </div>

                  </>
                  ) : (
                  <>
                  {/* ── EMPLOYEE SIMPLIFIED VIEW ─────────────────────── */}
                  <section className="wo-section-anim rounded-2xl p-3.5 border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-dark-text3">Status</div>
                        <span className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold capitalize ${(STATUSES.find(s => s.id === (wo.status || "open")) || STATUSES[1]).color}`}>
                          {formatStatus(wo.status || "open")}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-dark-text3">Priority</div>
                        <span className="mt-1 inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold capitalize bg-violet-500/15 text-violet-400 border-violet-500/30">
                          {wo.priority || "medium"}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-dark-text3">Assignee</div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-dark-text">
                          <User size={11} className="text-violet-400 shrink-0" />
                          <span className="truncate">{(wo.assignees || []).length ? wo.assignees.map(a => a.name).join(", ") : "Unassigned"}</span>
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-dark-text3">Start</div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-dark-text">
                          <Calendar size={11} className="text-emerald-400 shrink-0" />
                          {new Date(wo.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-dark-text3">Due</div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-dark-text">
                          <Calendar size={11} className={`${wo.deadline && isPastDue(wo.deadline) && wo.status !== "completed" ? "text-rose-400" : "text-amber-400"} shrink-0`} />
                          {wo.deadline ? formatDateTiny(wo.deadline) : "No deadline"}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-dark-text3">Progress</div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-dark-text">
                          <CheckCircle2 size={11} className="text-emerald-400 shrink-0" />
                          {wo.progress_percent != null ? `${wo.progress_percent}%` : (Number(wo.amount_target || 0) > 0 ? `${Math.min(100, Math.round((Number(wo.amount_done || 0) / Number(wo.amount_target)) * 100))}%` : "—")}
                        </div>
                      </div>
                    </div>
                    {wo.pending_reason && (
                      <div className="mt-3 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-600 dark:text-amber-300">
                        <span className="font-bold">Pending note: </span>{wo.pending_reason}
                      </div>
                    )}
                  </section>

                  <WorkOrderAssetPanels
                      key={`${canUpload}-${canDeleteAttachment}`}
                    workOrderId={workOrderId}
                    attachments={attachments}
                    isAdmin={isAdmin || currentUser?.role === "manager"}
                    canUpload={canUpload}
                    canDeleteAttachments={canDeleteAttachment}
                    isCreator={wo.created_by === currentUser?.id}
                    allowEmployeeUpload={wo.status !== "completed"}
                    onReload={reloadAttachments}
                  />
                  </>
                  )}

                </div>
              </>
            ) : loading ? null : <PageLoadError name="work order" message={loadError || "Please try loading this work order again."} onRetry={() => void fetchData()} className="relative z-10 flex-1" />}
            </PageLoadingBoundary>
          </div>
        </div>
      </div>

      {previewAttachment && (
        <PreviewLightbox
          url={previewAttachment.file_path.startsWith("http") ? previewAttachment.file_path : `${((import.meta as any).env.VITE_API_URL || "http://localhost:8000").replace(/\/$/, "")}/${previewAttachment.file_path.replace(/^\//, "")}`}
          filename={previewAttachment.filename}
          onClose={() => setPreviewAttachment(null)}
        />
      )}
    </>),
    document.body,
  );
}
