import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import React, { useState, useEffect, useRef } from "react";
import { api } from "../../lib/api";
import type { WorkOrderOut, DepartmentOut, AdminUserOut } from "../../types/workOrders";
import { X, UserCheck,  Building2, ChevronDown, ChevronRight, Search, Check, User } from "lucide-react";

interface Props {
  workOrder: WorkOrderOut;
  onClose: () => void;
  onSuccess: () => void;
  canAssign?: boolean;
}

const getAvatarColor = (name: string) => {
  const colors = [
    "bg-red-500/20 text-red-400", "bg-orange-500/20 text-orange-400",
    "bg-amber-500/20 text-amber-400", "bg-green-500/20 text-green-400",
    "bg-teal-500/20 text-teal-400", "bg-cyan-500/20 text-cyan-400",
    "bg-blue-500/20 text-blue-400", "bg-indigo-500/20 text-indigo-400",
    "bg-violet-500/20 text-violet-400", "bg-purple-500/20 text-purple-400",
    "bg-fuchsia-500/20 text-fuchsia-400", "bg-pink-500/20 text-pink-400",
    "bg-rose-500/20 text-rose-400",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return colors[Math.abs(hash) % colors.length];
};

export default function ReAssignModal({ workOrder, onClose, onSuccess, canAssign = true }: Props) {
  const mountedRef = useRef(true);
  const assignAccessRef = useRef(canAssign);
  assignAccessRef.current = canAssign;
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const [departments, setDepartments] = useState<DepartmentOut[]>([]);
  const [allUsers, setAllUsers] = useState<AdminUserOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  const [selectedUser, setSelectedUser] = useState<AdminUserOut | null>(null);
  const [customDesc, setCustomDesc] = useState("");
  const [search, setSearch] = useState("");
  const [expandedDepts, setExpandedDepts] = useState<Set<number | "none">>(new Set());

  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => { const frame = requestAnimationFrame(() => { if (mountedRef.current) setIsOpen(true); }); return () => cancelAnimationFrame(frame); }, []);

  const handleClose = () => { setIsOpen(false); setTimeout(() => { if (mountedRef.current) onClose(); }, 250); };

  useEffect(() => {
    api.workOrders.assignees()
      .then(users => {
        const active = users.filter(u => u.is_active).map(u => ({ ...u, department_id: u.department_id ?? 0 }));
        const depts: DepartmentOut[] = Array.from(new Map<number, DepartmentOut>(active.map(u => [
          u.department_id, { id: u.department_id, name: u.department_name || "Unassigned", description: null, created_at: "", member_count: 0 },
        ])).values());
        setDepartments(depts);
        setExpandedDepts(new Set(depts.map(d => d.id)));
        setAllUsers(active);
      })
      .catch(e => setError(e.message || "Failed to load users"))
      .finally(() => setLoading(false));
  }, []);

  const sq = search.toLowerCase();

  const filteredDepts = departments.map(dept => ({
    dept,
    members: allUsers.filter(u =>
      u.department_id === dept.id &&
      (!sq || u.username.toLowerCase().includes(sq) || u.email.toLowerCase().includes(sq))
    ),
  })).filter(({ members }) => members.length > 0);

  const toggleDept = (id: number) => {
    setExpandedDepts(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleSubmit = async () => {
    if (!mountedRef.current || !assignAccessRef.current) return;
    if (!selectedUser) { setError("Please select a person to assign to."); return; }
    setSubmitting(true); setError("");
    try {
      const desc = customDesc.trim()
        ? `${customDesc.trim()}\n\n[Re-assigned from: ${workOrder.display_id} — ${workOrder.title}]`
        : `[Re-assigned from: ${workOrder.display_id} — ${workOrder.title}]`;

      let deadline = workOrder.deadline;
      if (!deadline) {
        const defaultDate = new Date();
        defaultDate.setHours(defaultDate.getHours() + 24);
        deadline = defaultDate.toISOString();
      }

      await api.workOrders.create({
        title: workOrder.title,
        description: desc,
        assignees: [selectedUser.id],
        priority: workOrder.priority,
        deadline: deadline || undefined,
      });
      if (!mountedRef.current || !assignAccessRef.current) return;
      setSuccess(true);
      setTimeout(() => { if (mountedRef.current && assignAccessRef.current) { onSuccess(); handleClose(); } }, 1200);
    } catch (e: any) {
      setError(e.message || "Failed to re-assign work order");
    } finally {
      setSubmitting(false);
    }
  };

  const UserRow = ({ user }: { user: AdminUserOut }) => {
    const isSelected = selectedUser?.id === user.id;
    return (
      <button
        key={user.id}
        onClick={() => setSelectedUser(isSelected ? null : user)}
        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-all text-left ${
          isSelected ? "bg-indigo-500/15 border border-indigo-500/30" : "hover:bg-dark-bg3 border border-transparent"
        }`}
      >
        <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${getAvatarColor(user.username)}`}>
          {user.username.charAt(0).toUpperCase()}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-xs font-medium text-dark-text truncate">{user.username}</div>
          <div className="text-[10px] text-dark-text3 truncate">{user.email}</div>
        </div>
        {isSelected && <Check size={13} className="text-indigo-400 shrink-0" />}
      </button>
    );
  };

  return (
    <>
      <div
        className={`fixed inset-0 bg-black/60 z-[60] transition-opacity duration-250 ${isOpen ? "opacity-100" : "opacity-0"}`}
        onClick={handleClose}
      />
      <div className={`fixed inset-0 z-[70] flex items-center justify-center p-4 transition-all duration-250 ${isOpen ? "opacity-100 scale-100" : "opacity-0 scale-95"}`}>
        <div className="bg-dark-bg2 border border-dark-border rounded-2xl w-full max-w-lg shadow-2xl flex flex-col max-h-[85vh]" onClick={e => e.stopPropagation()}>

          {/* Header */}
          <div className="p-5 border-b border-dark-border shrink-0">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-indigo-500/15 flex items-center justify-center">
                  <UserCheck size={15} className="text-indigo-400" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold">Re-assign Work Order</h3>
                  <p className="text-[10px] text-dark-text3 mt-0.5 font-mono">{workOrder.display_id}</p>
                </div>
              </div>
              <button onClick={handleClose} className="text-dark-text3 hover:text-dark-text transition-colors p-1">
                <X size={16} />
              </button>
            </div>
            <div className="mt-3 bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2">
              <p className="text-xs font-medium text-dark-text line-clamp-2">{workOrder.title}</p>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-[10px] text-dark-text3">
                  Currently: {(workOrder.assignees || []).map(a => a.name).join(", ") || "Unassigned"}
                </span>
                <span className={`text-[9px] px-1.5 py-0.5 rounded font-semibold uppercase ${
                  workOrder.status === "completed" ? "bg-emerald-500/15 text-emerald-400" :
                  workOrder.status === "in_progress" ? "bg-blue-500/15 text-blue-400" :
                  workOrder.status === "on_hold" ? "bg-amber-500/15 text-amber-400" : "bg-gray-500/15 text-gray-400"
                }`}>{workOrder.status.replace("_", " ")}</span>
              </div>
            </div>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div>
              <label className="text-[11px] text-dark-text3 font-semibold uppercase tracking-wider block mb-1.5">Additional Note (optional)</label>
              <textarea
                value={customDesc}
                onChange={e => setCustomDesc(e.target.value)}
                placeholder="Add context for the new assignee..."
                className="input-field w-full h-20 text-xs resize-none"
              />
            </div>

            <div>
              <label className="text-[11px] text-dark-text3 font-semibold uppercase tracking-wider block mb-2">Select Assignee</label>
              <div className="relative mb-3">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  type="text"
                  placeholder="Search people..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="input-field w-full pl-8 py-1.5 text-xs"
                />
              </div>

              {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Re Assign" kind="list" avatar rows={4} />}>{loading ? null : (
                <div className="space-y-1 max-h-64 overflow-y-auto pr-1">
                  {/* Department sections */}
                  {filteredDepts.map(({ dept, members }) => (
                    <div key={dept.id}>
                      <button
                        onClick={() => toggleDept(dept.id)}
                        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-dark-bg3 transition-colors"
                      >
                        <Building2 size={12} className="text-indigo-400 shrink-0" />
                        <span className="text-[11px] font-semibold text-indigo-300 flex-1 text-left">{dept.name}</span>
                        <span className="text-[9px] text-dark-text3 bg-dark-bg3 px-1.5 py-0.5 rounded">{members.length}</span>
                        {expandedDepts.has(dept.id)
                          ? <ChevronDown size={11} className="text-dark-text3" />
                          : <ChevronRight size={11} className="text-dark-text3" />
                        }
                      </button>
                      {expandedDepts.has(dept.id) && (
                        <div className="ml-4 space-y-0.5 mt-0.5">
                          {members.map(user => <UserRow key={user.id} user={user} />)}
                        </div>
                      )}
                    </div>
                  ))}

                  {filteredDepts.length === 0 && (
                    <div className="text-center py-6 text-xs text-dark-text3">
                      No users found{search ? ` matching "${search}"` : ""}
                    </div>
                  )}
                </div>
              )}</PageLoadingBoundary>}
            </div>

            {selectedUser && (
              <div className="bg-indigo-500/8 border border-indigo-500/20 rounded-lg p-3 flex items-center gap-2.5">
                <div className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 ${getAvatarColor(selectedUser.username)}`}>
                  {selectedUser.username.charAt(0).toUpperCase()}
                </div>
                <div>
                  <div className="text-xs font-semibold text-dark-text">{selectedUser.username}</div>
                  <div className="text-[10px] text-indigo-400">Will receive a new "Open" work order</div>
                </div>
              </div>
            )}

            {error && <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 text-xs text-red-400">{error}</div>}
            {success && (
              <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-lg p-3 text-xs text-emerald-400 flex items-center gap-2">
                <Check size={14} /> Work order re-assigned successfully!
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="p-5 border-t border-dark-border shrink-0 flex gap-2">
            <button onClick={handleClose} className="btn-secondary flex-1">Cancel</button>
            <button
              onClick={handleSubmit}
              disabled={!canAssign || !selectedUser || submitting || success}
              className="btn-primary flex-1"
             aria-busy={submitting}>
              {submitting ? <><Check size={13} /> Assigning...</>
                : success ? <><Check size={13} /> Assigned!</>
                : <><UserCheck size={13} /> Re-assign Task</>}
            {submitting && <span className="sr-only">Working…</span>}</button>
          </div>
        </div>
      </div>
    </>
  );
}
