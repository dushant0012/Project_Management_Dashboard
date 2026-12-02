import { PopupHeader } from "../ui/PopupHeader";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import React, { useState, useEffect, useRef } from "react";
import { api } from "../../lib/api";
import type { DepartmentOut, AdminUserOut } from "../../types/workOrders";
import TaskDurationSelect from "./TaskDurationSelect";
import {
  X, ClipboardList, Building2, ChevronDown, ChevronRight, Search, Check,
   ShoppingBag, Plus, Calendar, Paperclip, Link as LinkIcon, UserCheck
} from "lucide-react";

interface ProductInfo {
  styleNumber: string;
  vendor?: string;
  price?: number | null;
  status?: string;
  imageUrl?: string;
}

type SubtaskDraft = {
  title: string;
  assigned_to: number | null;
  priority: string;
  status: string;
  start_date: string;
  deadline: string;
};

const SUBTASK_GRID = "grid grid-cols-[32px_minmax(170px,1fr)_112px_112px_150px_116px_116px_36px]";

interface Props {
  product: ProductInfo;
  onClose: () => void;
  onSuccess?: () => void;
  initialTitle?: string;
  initialDescription?: string;
}

const getAvatarColor = (name: string) => {
  const colors = [
    "bg-red-500/20 text-red-400 border-red-500/30",
    "bg-amber-500/20 text-amber-400 border-amber-500/30",
    "bg-emerald-500/20 text-emerald-400 border-emerald-500/30",
    "bg-sky-500/20 text-sky-400 border-sky-500/30",
    "bg-indigo-500/20 text-indigo-400 border-indigo-500/30",
    "bg-violet-500/20 text-violet-400 border-violet-500/30",
    "bg-fuchsia-500/20 text-fuchsia-400 border-fuchsia-500/30",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return colors[Math.abs(hash) % colors.length];
};

const getDefaultDescription = (product: ProductInfo) => {
  const parts = [
    `Style: ${product.styleNumber}`,
    `Vendor: ${product.vendor || "N/A"}`,
    `Retail: ${product.price != null ? (typeof product.price === "number" ? product.price.toFixed(2) : product.price) : "N/A"}`,
  ];
  if (product.status) {
    parts.push(`Approval: ${product.status}`);
  }
  return parts.join("\n");
};

export default function ProductWorkOrderModal({ product, onClose, onSuccess, initialTitle, initialDescription }: Props) {
  const [departments, setDepartments] = useState<DepartmentOut[]>([]);
  const [allUsers, setAllUsers] = useState<AdminUserOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  const [selectedUser, setSelectedUser] = useState<AdminUserOut | null>(null);
  const [title, setTitle] = useState(initialTitle || `Product Task: ${product.styleNumber}`);
  const [customDesc, setCustomDesc] = useState(initialDescription || getDefaultDescription(product));
  const [priority, setPriority] = useState("medium");
  const [amountTarget, setAmountTarget] = useState("");
  const [amountUnit, setAmountUnit] = useState("products");
  const [neededTimeMinutes, setNeededTimeMinutes] = useState(0);
  const [search, setSearch] = useState("");
  const [expandedDepts, setExpandedDepts] = useState<Set<number>>(new Set());

  // Deadline & Subtasks & Attachments
  const [deadlineDate, setDeadlineDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [subtasks, setSubtasks] = useState<SubtaskDraft[]>([]);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [urlAttachments, setUrlAttachments] = useState<{ url: string; title: string }[]>([]);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [urlDraft, setUrlDraft] = useState("");
  const [urlTitleDraft, setUrlTitleDraft] = useState("");

  const shellRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    requestAnimationFrame(() => setIsOpen(true));
  }, []);

  useEffect(() => {
    if (!initialTitle) {
      setTitle(`Product Task: ${product.styleNumber}`);
    }
    if (!initialDescription) {
      setCustomDesc(getDefaultDescription(product));
    }
  }, [product.styleNumber, product.vendor, product.price, product.status, initialTitle, initialDescription]);

  useEffect(() => {
    Promise.all([
      api.admin.departments.list(),
      api.admin.users.list(),
    ]).then(([depts, users]) => {
      setDepartments(depts);
      setAllUsers(users.filter((u: any) => u.is_active));
      setExpandedDepts(new Set(depts.map(d => d.id)));
    }).catch(e => setError(e.message || "Failed to load users")).finally(() => setLoading(false));
  }, []);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!shellRef.current) return;
    const rect = shellRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    shellRef.current.style.setProperty("--wo-mx", `${x}px`);
    shellRef.current.style.setProperty("--wo-my", `${y}px`);
  };

  const handleClose = () => {
    setIsOpen(false);
    setTimeout(onClose, 250);
  };

  const handleAddSubtask = () => {
    if (!newSubtaskTitle.trim()) return;
    setSubtasks((prev) => [...prev, {
      title: newSubtaskTitle.trim(),
      assigned_to: selectedUser?.id ?? null,
      priority,
      status: "open",
      start_date: "",
      deadline: deadlineDate,
    }]);
    setNewSubtaskTitle("");
    setAddingSubtask(false);
  };

  const updateSubtaskDraft = (index: number, patch: Partial<SubtaskDraft>) => {
    setSubtasks((prev) => prev.map((item, i) => i === index ? { ...item, ...patch } : item));
  };

  const userLabel = (id: number | null) => {
    if (!id) return "Unassigned";
    const user = allUsers.find((u) => u.id === id);
    return user ? ((user as any).name || user.username) : "Unassigned";
  };

  const handleAddUrlAttachment = () => {
    if (!urlDraft.trim()) return;
    setUrlAttachments((prev) => [...prev, { url: urlDraft.trim(), title: urlTitleDraft.trim() || urlDraft.trim() }]);
    setUrlDraft("");
    setUrlTitleDraft("");
    setShowUrlInput(false);
  };

  const handleSubmit = async () => {
    if (!selectedUser) { setError("Please select an assignee."); return; }
    if (!title.trim()) { setError("Please enter a task title."); return; }
    setSubmitting(true);
    setError("");
    try {
      const finalDeadline = deadlineDate ? new Date(deadlineDate).toISOString() : new Date(Date.now() + 86400000).toISOString();

      const createdWo = await api.workOrders.create({
        title: title.trim(),
        description: customDesc.trim(),
        assignees: [selectedUser.id],
        priority,
        deadline: finalDeadline,
        imported_from: product.styleNumber,
        assigned_styles: [product.styleNumber],
        amount_target: Number(amountTarget) || 0,
        amount_done: 0,
        amount_unit: amountUnit.trim() || null,
        time_spent_minutes: neededTimeMinutes,
      });

      if (createdWo?.id) {
        // Add subtasks
        if (subtasks.length > 0) {
          for (const st of subtasks) {
            if (st.title.trim()) {
              await api.workOrders.subtasks.create(createdWo.id, {
                title: st.title.trim(),
                assigned_to: st.assigned_to,
                priority: st.priority,
                status: st.status,
                start_date: st.start_date || null,
                deadline: st.deadline || null,
              }).catch(() => {});
            }
          }
        }
        // Add URL attachments
        if (urlAttachments.length > 0) {
          for (const att of urlAttachments) {
            await api.workOrders.addAttachmentUrl(createdWo.id, att.url, att.title).catch(() => {});
          }
        }
      }

      setSuccess(true);
      setTimeout(() => { onSuccess?.(); handleClose(); }, 1000);
    } catch (e: any) {
      setError(e.message || "Failed to create work order");
    } finally {
      setSubmitting(false);
    }
  };

  const filteredDepts = departments.map(dept => {
    const members = allUsers.filter(u =>
      u.department_id === dept.id &&
      (search === "" || u.username.toLowerCase().includes(search.toLowerCase()))
    );
    return { dept, members };
  }).filter(({ members }) => members.length > 0 || search === "");

  const toggleDept = (id: number) => {
    setExpandedDepts(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  return (
    <>
      <style>{`
        @keyframes wo-aurora-rotate {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        .wo-spotlight::before {
          content: "";
          position: absolute; inset: 0;
          border-radius: inherit;
          background: radial-gradient(500px circle at var(--wo-mx, 50%) var(--wo-my, 50%), rgba(52,211,153,0.10), rgba(139,92,246,0.06) 25%, transparent 45%);
          pointer-events: none;
          transition: background 120ms linear;
          z-index: 1;
        }
      `}</style>

      {/* Backdrop */}
      <div className={`fixed inset-0 z-[110] bg-slate-950/65 backdrop-blur-sm transition-opacity duration-300 ${isOpen ? "opacity-100" : "opacity-0"}`} onClick={handleClose} />

      {/* Centered Liquid Glass Modal */}
      <div className="fixed inset-0 z-[111] flex items-center justify-center p-3 sm:p-4 pointer-events-none" style={{ perspective: "1400px" }}>
        <div
          role="dialog"
          aria-modal="true"
          className={`pointer-events-auto relative w-full max-w-4xl max-h-[92vh] flex flex-col transition-all duration-500 ease-[cubic-bezier(.34,1.56,.64,1)] ${
            isOpen ? "opacity-100 scale-100" : "opacity-0 scale-95"
          }`}
        >
          {/* Conic Aurora Rotating Border */}
          <div aria-hidden className="pointer-events-none absolute -inset-[1px] rounded-3xl overflow-hidden opacity-70">
            <div
              className="absolute -inset-[100%]"
              style={{
                background: "conic-gradient(from 0deg, transparent 0%, rgba(16,185,129,0.65) 12%, rgba(45,212,191,0.65) 22%, rgba(56,189,248,0.6) 34%, rgba(139,92,246,0.6) 48%, rgba(217,70,239,0.55) 58%, transparent 68%, transparent 100%)",
                animation: "wo-aurora-rotate 8s linear infinite",
              }}
            />
          </div>

          {/* Inner Glass Shell */}
          <div
            ref={shellRef}
            onMouseMove={handleMouseMove}
            className="wo-spotlight relative flex flex-col max-h-[90vh] rounded-3xl border border-slate-200 bg-white shadow-[0_25px_80px_rgba(15,23,42,0.24)] overflow-hidden dark:border-white/10 dark:bg-gradient-to-br dark:from-[#050914] dark:via-[#0a0f1e] dark:to-[#040a12] dark:backdrop-blur-2xl dark:shadow-[0_25px_80px_rgba(0,0,0,0.85)]"
          >
            {/* Header section */}
            <div className="shrink-0 relative z-10 border-b border-slate-200 bg-slate-50  dark:border-white/10 dark:bg-white/[0.02]">
              <PopupHeader crumbs="Assign work order" title={                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Task title..."
                  className="tm-ttl-input" aria-label="Task title" />} review={{ kind: "assign_work_order", label: "Assign work order" }} actions={                <button
                  type="button" aria-label="Close work order"
                  onClick={handleClose}
                  className="rounded-full p-1.5 text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-white/10 dark:hover:text-white"
                >
                  <X size={18} />
                </button>} />

              {/* Pills Bar */}
              <div className="flex flex-wrap items-center gap-2 px-8 py-3 text-xs">
                {/* Priority Selector Pills */}
                <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5 dark:border-white/10 dark:bg-white/[0.04]">
                  {["low", "medium", "high", "urgent"].map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPriority(p)}
                      className={`px-2.5 py-1 rounded-md text-[10px] font-bold uppercase transition-all ${
                        priority === p
                          ? p === "low"
                            ? "bg-gray-500/30 text-gray-200 shadow-[0_0_8px_rgba(156,163,175,0.4)]"
                            : p === "medium"
                            ? "bg-amber-500/30 text-amber-200 shadow-[0_0_10px_rgba(245,158,11,0.4)]"
                            : p === "high"
                            ? "bg-orange-500/30 text-orange-200 shadow-[0_0_10px_rgba(249,115,22,0.4)]"
                            : "bg-rose-500/30 text-rose-200 shadow-[0_0_10px_rgba(244,63,94,0.4)]"
                          : "text-slate-500 hover:text-slate-900 dark:text-dark-text3 dark:hover:text-white"
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>

                {/* Assignee Badge */}
                {selectedUser ? (
                  <div className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${getAvatarColor(selectedUser.username)}`}>
                    <div className="h-4 w-4 rounded-full bg-white/20 flex items-center justify-center text-[9px] font-bold">
                      {selectedUser.username.charAt(0).toUpperCase()}
                    </div>
                    <span>{selectedUser.username}</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300">
                    <UserCheck size={12} /> Select Assignee
                  </div>
                )}

                {/* Due Date Input Pill */}
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-dark-text2">
                  <Calendar size={12} className="text-indigo-400 shrink-0" />
                  <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-dark-text3">Due:</span>
                  <input
                    type="date"
                    value={deadlineDate}
                    onChange={(e) => setDeadlineDate(e.target.value)}
                    className="cursor-pointer bg-transparent text-[11px] font-mono text-indigo-700 focus:outline-none dark:text-indigo-300"
                  />
                </div>

                {/* Product Style Link Pill */}
                <div className="ml-auto flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                  <ShoppingBag size={11} /> Style #{product.styleNumber}
                </div>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5 relative z-10">

              {/* Subtasks Section */}
              {(() => {
                const total = subtasks.length;
                const pct = 0;
                return (
                  <section className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-white to-teal-50 p-3.5 shadow-sm dark:border-white/10 dark:bg-gradient-to-br dark:from-emerald-500/[0.08] dark:via-white/[0.02] dark:to-teal-500/[0.06] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
                    <div className="mb-2.5 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-emerald-400/30 bg-gradient-to-br from-emerald-500/30 to-teal-500/30 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.35)]">
                          <Check size={13} />
                        </div>
                        <div>
                          <div className="text-[13px] font-bold tracking-tight text-slate-950 dark:text-white">Subtasks</div>
                          <div className="text-[10px] text-slate-500 dark:text-dark-text3">0 of {total} complete</div>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-gradient-to-br from-emerald-500/25 to-teal-500/25 px-2.5 py-1 text-[10px] font-bold tabular-nums text-emerald-100 shadow-[0_0_12px_rgba(16,185,129,0.35)]">
                        {pct}%
                      </span>
                    </div>
                    <div className="mb-3 h-2 w-full overflow-hidden rounded-full bg-slate-200 ring-1 ring-slate-200 dark:bg-white/5 dark:ring-white/5">
                      <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-fuchsia-400 to-cyan-400 transition-all duration-700" style={{ width: String(pct) + "%" }} />
                    </div>

                    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-black/20">
                      <div className="min-w-[780px]">
                        <div className={SUBTASK_GRID + " items-center border-b border-slate-200 bg-slate-50 px-2 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-dark-text3"}>
                          <div />
                          <div className="px-1">Task</div>
                          <div className="px-1 text-center">Status</div>
                          <div className="px-1 text-center">Priority</div>
                          <div className="px-1 text-center">Assignee</div>
                          <div className="px-1 text-center">Start</div>
                          <div className="px-1 text-center">Due</div>
                          <div />
                        </div>

                        {subtasks.length === 0 && <p className="px-3 py-4 text-xs italic text-slate-500 dark:text-dark-text3">No subtasks yet</p>}
                        {subtasks.map((sub, i) => (
                          <div key={i} className={"group " + SUBTASK_GRID + " items-center border-b border-slate-100 px-2 py-1.5 transition-colors last:border-b-0 hover:bg-slate-50 dark:border-white/[0.05] dark:hover:bg-white/[0.04]"}>
                            <div className="flex justify-center">
                              <span className="flex h-5 w-5 items-center justify-center rounded-md border border-emerald-400/30 bg-emerald-500/15 text-emerald-300"><Check size={11} /></span>
                            </div>
                            <input
                              value={sub.title}
                              onChange={(e) => updateSubtaskDraft(i, { title: e.target.value })}
                              className="min-w-0 rounded-md border border-transparent bg-transparent px-1 py-1 text-xs font-medium text-slate-700 outline-none hover:border-slate-200 focus:border-indigo-500 focus:bg-white dark:text-dark-text2 dark:hover:border-white/10 dark:focus:border-indigo-400 dark:focus:bg-dark-bg/70"
                            />
                            <select value={sub.status} onChange={(e) => updateSubtaskDraft(i, { status: e.target.value })} className="mx-1 h-7 rounded-md border border-slate-200 bg-white px-2 text-[10px] font-bold uppercase text-blue-700 outline-none dark:border-white/10 dark:bg-dark-bg dark:text-blue-300">
                              <option value="open">Open</option>
                              <option value="in_progress">In Progress</option>
                              <option value="on_hold">On Hold</option>
                              <option value="completed">Done</option>
                            </select>
                            <select value={sub.priority} onChange={(e) => updateSubtaskDraft(i, { priority: e.target.value })} className="mx-1 h-7 rounded-md border border-slate-200 bg-white px-2 text-[10px] font-bold uppercase text-amber-700 outline-none dark:border-white/10 dark:bg-dark-bg dark:text-amber-300">
                              <option value="urgent">Urgent</option>
                              <option value="high">High</option>
                              <option value="medium">Medium</option>
                              <option value="low">Low</option>
                            </select>
                            <select value={sub.assigned_to ?? ""} onChange={(e) => updateSubtaskDraft(i, { assigned_to: e.target.value ? Number(e.target.value) : null })} className="mx-1 h-7 rounded-md border border-slate-200 bg-white px-2 text-[10px] font-semibold text-indigo-700 outline-none dark:border-white/10 dark:bg-dark-bg dark:text-indigo-200" title={userLabel(sub.assigned_to)}>
                              <option value="">Unassigned</option>
                              {allUsers.map((user) => <option key={user.id} value={user.id}>{(user as any).name || user.username}</option>)}
                            </select>
                            <input type="date" value={sub.start_date} onChange={(e) => updateSubtaskDraft(i, { start_date: e.target.value })} className="mx-1 h-7 rounded-md border border-slate-200 bg-white px-2 text-[10px] text-slate-700 outline-none dark:border-white/10 dark:bg-dark-bg dark:text-dark-text2" />
                            <input type="date" value={sub.deadline} onChange={(e) => updateSubtaskDraft(i, { deadline: e.target.value })} className="mx-1 h-7 rounded-md border border-slate-200 bg-white px-2 text-[10px] text-slate-700 outline-none dark:border-white/10 dark:bg-dark-bg dark:text-dark-text2" />
                            <button type="button" onClick={() => setSubtasks((prev) => prev.filter((_, idx) => idx !== i))} className="flex h-7 w-7 items-center justify-center rounded-md text-dark-text3 opacity-70 transition-colors hover:bg-red-500/10 hover:text-red-300 group-hover:opacity-100" title="Delete subtask">
                              <X size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>

                    {addingSubtask ? (
                      <div className="mt-3 flex items-center gap-2">
                        <input
                          type="text"
                          value={newSubtaskTitle}
                          onChange={(e) => setNewSubtaskTitle(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") handleAddSubtask(); }}
                          placeholder="Type subtask and press enter..."
                          autoFocus
                          className="h-9 flex-1 rounded-md border border-indigo-300 bg-white px-3 text-xs text-slate-900 outline-none dark:border-indigo-500/40 dark:bg-dark-bg3 dark:text-white"
                        />
                        <button type="button" onClick={handleAddSubtask} disabled={!newSubtaskTitle.trim()} className="h-9 rounded-md bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40">Add</button>
                        <button type="button" onClick={() => { setAddingSubtask(false); setNewSubtaskTitle(""); }} className="h-9 rounded-md bg-slate-100 px-3 text-xs text-slate-600 hover:text-slate-950 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:text-white">Cancel</button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => setAddingSubtask(true)} className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-indigo-300 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-400/30 dark:bg-indigo-500/5 dark:text-indigo-200 dark:hover:bg-indigo-500/10">
                        <Plus size={14} /> Add Subtask
                      </button>
                    )}
                  </section>
                );
              })()}


              {/* Measurable Work Section */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">Measurable Work</div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-dark-text3">Set target amount, unit, and needed time. Employee updates completed count later.</div>
                  </div>
                  <div className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold text-emerald-300">
                    0%
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <label className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Target Amount</span>
                    <input type="number" min="0" value={amountTarget} onChange={e => setAmountTarget(e.target.value)} placeholder="10" className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 outline-none focus:border-emerald-500 dark:border-white/10 dark:bg-dark-bg3 dark:text-white" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Unit</span>
                    <input type="text" value={amountUnit} onChange={e => setAmountUnit(e.target.value)} placeholder="products" className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 outline-none focus:border-emerald-500 dark:border-white/10 dark:bg-dark-bg3 dark:text-white" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Needed Time</span>
                    <TaskDurationSelect value={neededTimeMinutes} onChange={setNeededTimeMinutes} size="sm" />
                  </label>
                </div>
              </div>
              {/* Description Section */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-indigo-300">◆ Description</span>
                </div>
                <textarea
                  value={customDesc}
                  onChange={(e) => setCustomDesc(e.target.value)}
                  placeholder="Task instructions and description..."
                  className="w-full min-h-[110px] rounded-xl border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-dark-bg/80 dark:text-dark-text dark:placeholder-dark-text3"
                />
              </div>

              {/* Attachments Section */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <Paperclip size={13} className="text-sky-400" />
                    <span className="text-xs font-bold uppercase tracking-wider text-sky-700 dark:text-sky-300">Attachments</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowUrlInput(true)}
                    className="flex items-center gap-1 text-[11px] font-semibold text-sky-400 hover:text-sky-300"
                  >
                    <LinkIcon size={12} /> Add URL
                  </button>
                </div>

                {urlAttachments.length > 0 ? (
                  <div className="space-y-1.5">
                    {urlAttachments.map((att, i) => (
                      <div key={i} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-white/5 dark:bg-white/[0.03]">
                        <a href={att.url} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline truncate min-w-0">
                          🔗 {att.title}
                        </a>
                        <button type="button" onClick={() => setUrlAttachments(prev => prev.filter((_, idx) => idx !== i))} className="text-dark-text3 hover:text-red-400">
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs italic text-slate-500 dark:text-dark-text3">No attachments yet</p>
                )}

                {showUrlInput && (
                  <div className="mt-3 flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-dark-bg">
                    <input
                      type="text"
                      value={urlTitleDraft}
                      onChange={e => setUrlTitleDraft(e.target.value)}
                      placeholder="Title (e.g. Design Spec / Sheet)"
                      className="input-field bg-white text-xs dark:bg-dark-bg3"
                    />
                    <input
                      type="text"
                      value={urlDraft}
                      onChange={e => setUrlDraft(e.target.value)}
                      placeholder="https://..."
                      className="input-field bg-white text-xs dark:bg-dark-bg3"
                    />
                    <div className="flex justify-end gap-2 mt-1">
                      <button type="button" onClick={() => setShowUrlInput(false)} className="px-2.5 py-1 text-xs text-dark-text3">Cancel</button>
                      <button type="button" onClick={handleAddUrlAttachment} className="px-3 py-1 rounded bg-sky-600 text-xs font-semibold text-white">Save Link</button>
                    </div>
                  </div>
                )}
              </div>

              {/* Assignee Selection Grid */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <UserCheck size={14} className="text-indigo-400" />
                    <span className="text-xs font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Assign To</span>
                  </div>
                  <div className="relative w-56">
                    <Search size={11} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-indigo-400" />
                    <input
                      type="text"
                      placeholder="🔍 Search or type @name..."
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className="w-full rounded-lg border border-indigo-200 bg-white py-1 pl-7 pr-2.5 text-[11px] text-slate-900 placeholder-slate-400 focus:border-indigo-400 focus:outline-none dark:border-indigo-500/30 dark:bg-dark-bg/90 dark:text-white dark:placeholder-indigo-300/50"
                    />
                  </div>
                </div>

                {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Product Work Order" kind="list" avatar rows={4} />}>{loading ? null : (
                  <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                    {allUsers
                      .filter((u) => {
                        const q = search.replace(/^@/, "").trim().toLowerCase();
                        if (!q) return true;
                        const nameVal = (u as any).name || u.username;
                        return u.username.toLowerCase().includes(q) || nameVal.toLowerCase().includes(q);
                      })
                      .map((user) => {
                        const isSelected = selectedUser?.id === user.id;
                        return (
                          <button
                            key={user.id}
                            type="button"
                            onClick={() => setSelectedUser(isSelected ? null : user)}
                            className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl transition-all text-left border ${
                              isSelected
                                ? "bg-indigo-600 border-indigo-600 text-white shadow-[0_0_12px_rgba(99,102,241,0.25)] dark:bg-indigo-500/20 dark:border-indigo-500/50"
                                : "bg-white border-slate-200 text-slate-700 hover:border-indigo-200 hover:bg-indigo-50 hover:text-slate-950 dark:bg-dark-bg/60 dark:border-white/5 dark:text-dark-text2 dark:hover:border-white/20 dark:hover:bg-white/[0.04] dark:hover:text-white"
                            }`}
                          >
                            <div className={`w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 border ${getAvatarColor(user.username)}`}>
                              {user.username.slice(0, 2).toUpperCase()}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="text-xs font-semibold truncate">{user.username}</div>
                              <div className="truncate text-[10px] text-slate-500 dark:text-dark-text3">{user.department_name || "No department"}</div>
                            </div>
                            {isSelected && <Check size={14} className="text-indigo-400 shrink-0" />}
                          </button>
                        );
                      })}
                  </div>
                )}</PageLoadingBoundary>}
              </div>

              {error && (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
                  {error}
                </div>
              )}
              {success && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-center gap-2 font-semibold">
                  <Check size={16} /> Work order created and assigned successfully!
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="shrink-0 relative z-10 flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5 dark:border-white/10 dark:bg-white/[0.02]">
              <button
                type="button"
                onClick={handleClose}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 dark:border-white/10 dark:bg-white/5 dark:text-dark-text2 dark:hover:bg-white/10 dark:hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!selectedUser || submitting || success || !title.trim()}
                className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-600 via-teal-600 to-indigo-600 px-6 py-2 text-xs font-bold text-white shadow-[0_0_20px_rgba(16,185,129,0.3)] hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
               aria-busy={submitting}>
                {submitting ? (
                  <><ClipboardList size={14} /> Creating Task...</>
                ) : (
                  <><ClipboardList size={14} /> Assign Work Order</>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}



