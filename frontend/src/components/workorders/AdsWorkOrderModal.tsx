import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, Building2, Check, ChevronDown, ChevronRight, ClipboardList, Search, UserCheck } from "lucide-react";
import { Modal } from "../panel/Modal";
import { api } from "../../lib/api";
import type { AdminUserOut, DepartmentOut, WorkOrderOut } from "../../types/workOrders";
import { canAssignAdsTask } from "./adsTaskPermissions";

export interface AdsTaskContext {
  sourceId: string;
  sourceLabel: string;
  title: string;
  summary?: string;
  recommendation: string;
  evidence?: string[];
  dateRange: { start: string; end: string };
  suggestedPriority?: "low" | "medium" | "high" | "urgent";
}

interface Props {
  task: AdsTaskContext;
  onClose: () => void;
  onSuccess?: (workOrder: WorkOrderOut) => void;
}

function buildDescription(task: AdsTaskContext, notes: string): string {
  const sections = [
    task.summary ? `Context:\n${task.summary}` : "",
    task.evidence?.length ? `Evidence:\n${task.evidence.map(item => `- ${item}`).join("\n")}` : "",
    `Recommended action:\n${task.recommendation}`,
    `Source: ${task.sourceLabel}`,
    `Ads reporting period: ${task.dateRange.start} to ${task.dateRange.end}`,
    notes.trim() ? `Additional notes:\n${notes.trim()}` : "",
  ];
  return sections.filter(Boolean).join("\n\n");
}

export default function AdsWorkOrderModal({ task, onClose, onSuccess }: Props) {
  const formId = useId();
  const [departments, setDepartments] = useState<DepartmentOut[]>([]);
  const [users, setUsers] = useState<AdminUserOut[]>([]);
  const [selectedUser, setSelectedUser] = useState<AdminUserOut | null>(null);
  const [expandedDepts, setExpandedDepts] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const [title, setTitle] = useState(`Ads Task: ${task.title}`);
  const [notes, setNotes] = useState("");
  const [priority, setPriority] = useState(task.suggestedPriority || "medium");
  const [loading, setLoading] = useState(true);
  const [canAssign, setCanAssign] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState("");
  const mountedRef = useRef(false);
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    mountedRef.current = true;
    api.workOrders.capabilities()
      .then(async capabilities => {
        if (!canAssignAdsTask(capabilities)) throw new Error("You do not have permission to create and assign tasks.");
        const allUsers = await api.workOrders.assignees();
        if (cancelled) return;
        const activeUsers = allUsers.filter(user => user.is_active !== false).map(user => ({ ...user, department_id: user.department_id ?? 0 }));
        const depts = Array.from(new Map<number, DepartmentOut>(activeUsers.map(user => [user.department_id, {
          id: user.department_id, name: user.department_name || "Unassigned", description: null, created_at: "", member_count: 0,
        }])).values());
        setDepartments(depts);
        setUsers(activeUsers);
        setCanAssign(true);

        const adsDepartment = depts.find(dept => dept.name.toLowerCase() === "ads");
        setExpandedDepts(new Set(adsDepartment ? [adsDepartment.id] : depts.map(dept => dept.id)));
      })
      .catch(e => { if (!cancelled) setError(e.message || "Failed to load permitted assignees"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => {
      cancelled = true;
      mountedRef.current = false;
      if (successTimerRef.current !== null) clearTimeout(successTimerRef.current);
    };
  }, []);

  const groupedUsers = useMemo(() => departments.map(dept => ({
    dept,
    members: users.filter(user =>
      user.department_id === dept.id
      && (!search || user.username.toLowerCase().includes(search.toLowerCase()))
    ),
  })).filter(group => group.members.length > 0), [departments, users, search]);

  const toggleDepartment = (id: number) => {
    setExpandedDepts(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = async () => {
    if (!mountedRef.current || !canAssign || loading || submitting || success) return;
    if (!selectedUser) {
      setError("Please select an assignee.");
      return;
    }
    if (!title.trim()) {
      setError("Please enter a task title.");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      const capabilities = await api.workOrders.capabilities();
      if (!mountedRef.current) return;
      if (!canAssignAdsTask(capabilities)) {
        setCanAssign(false);
        throw new Error("You no longer have permission to create and assign tasks.");
      }
      const deadline = new Date();
      deadline.setHours(deadline.getHours() + 24);
      const workOrder = await api.workOrders.create({
        title: title.trim(),
        description: buildDescription(task, notes),
        assignees: [selectedUser.id],
        priority,
        deadline: deadline.toISOString(),
        imported_from: task.sourceId,
      });
      if (!mountedRef.current) return;
      setSuccess(true);
      successTimerRef.current = setTimeout(() => {
        if (!mountedRef.current) return;
        onSuccess?.(workOrder);
        onClose();
      }, 900);
    } catch (e: any) {
      if (mountedRef.current) setError(e.message || "Failed to create work order");
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <Modal
      formDialog busy={submitting} width={512} maxHeight="90vh" onClose={onClose}
      ariaLabel="Assign Ads Task" subtitle={task.sourceLabel}
      title={<span className="flex items-center gap-2"><ClipboardList size={15} className="text-emerald-500" aria-hidden="true" />Assign Ads Task</span>}
      footer={<>
        <button type="button" onClick={onClose} disabled={submitting} className="btn-secondary flex-1">Cancel</button>
        <button type="button" onClick={submit} disabled={!canAssign || loading || !selectedUser || submitting || success || !title.trim()} className="btn-primary flex-1" aria-busy={submitting}>
          {submitting ? <><UserCheck size={13} /> Creating...</> : <><UserCheck size={13} /> Assign Task</>}
        </button>
      </>}
    >
        <div className="p-5 space-y-4">
          <div>
            <label htmlFor={`${formId}-title`} className="text-[11px] text-dark-text3 font-semibold uppercase block mb-1.5">Task Title</label>
            <input id={`${formId}-title`} value={title} onChange={e => setTitle(e.target.value)} className="input-field w-full text-sm" />
          </div>

          <div className="bg-dark-bg3/50 border border-dark-border rounded-lg p-3">
            {task.summary && <p className="text-[11px] text-dark-text2 leading-relaxed">{task.summary}</p>}
            <div className="mt-2 text-[10px] text-dark-text3">
              <span className="font-semibold text-indigo-400">Recommended action: </span>{task.recommendation}
            </div>
            <div className="mt-2 text-[9px] text-dark-text3">{task.dateRange.start} to {task.dateRange.end}</div>
          </div>

          <div>
            <label htmlFor={`${formId}-notes`} className="text-[11px] text-dark-text3 font-semibold uppercase block mb-1.5">Additional Notes</label>
            <textarea
              id={`${formId}-notes`}
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Add context for the assignee..."
              className="input-field w-full h-20 text-xs resize-none"
            />
          </div>

          <div>
            <span className="text-[11px] text-dark-text3 font-semibold uppercase block mb-1.5">Priority</span>
            <div className="grid grid-cols-4 gap-2" role="group" aria-label="Priority">
              {(["low", "medium", "high", "urgent"] as const).map(option => (
                <button
                  key={option}
                  type="button" aria-pressed={priority === option}
                  onClick={() => setPriority(option)}
                  className={`py-1.5 rounded-md text-[10px] font-bold uppercase border ${
                    priority === option
                      ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/40"
                      : "bg-dark-bg3 text-dark-text3 border-dark-border hover:text-dark-text"
                  }`}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor={`${formId}-assignee-search`} className="text-[11px] text-dark-text3 font-semibold uppercase block mb-1.5">Assign To</label>
            <div className="relative mb-2">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
              <input
                id={`${formId}-assignee-search`}
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search employees..."
                className="input-field w-full pl-8 py-1.5 text-xs"
              />
            </div>

            <div className="max-h-52 overflow-y-auto space-y-1">
              {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Ads Work Order" kind="list" avatar rows={4} />}>{loading ? null : groupedUsers.length === 0 ? (
                <div className="text-center py-5 text-xs text-dark-text3">No employees found</div>
              ) : groupedUsers.map(({ dept, members }) => (
                <div key={dept.id}>
                  <button type="button" aria-expanded={expandedDepts.has(dept.id)} onClick={() => toggleDepartment(dept.id)} className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-dark-bg3">
                    <Building2 size={12} className="text-indigo-400" />
                    <span className="text-[11px] font-semibold text-indigo-300 flex-1 text-left">{dept.name}</span>
                    <span className="text-[9px] text-dark-text3">{members.length}</span>
                    {expandedDepts.has(dept.id) ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </button>
                  {expandedDepts.has(dept.id) && members.map(user => (
                    <button
                      key={user.id}
                      type="button" aria-pressed={selectedUser?.id === user.id}
                      onClick={() => setSelectedUser(selectedUser?.id === user.id ? null : user)}
                      className={`ml-4 w-[calc(100%-1rem)] flex items-center gap-2 px-2.5 py-2 rounded-md border text-left ${
                        selectedUser?.id === user.id
                          ? "bg-indigo-500/15 border-indigo-500/30"
                          : "border-transparent hover:bg-dark-bg3"
                      }`}
                    >
                      <span className="w-6 h-6 rounded-full bg-indigo-500/15 text-indigo-300 flex items-center justify-center text-[10px] font-bold">
                        {user.username.charAt(0).toUpperCase()}
                      </span>
                      <span className="flex-1 text-xs text-dark-text">{user.username}</span>
                      {selectedUser?.id === user.id && <Check size={13} className="text-indigo-400" />}
                    </button>
                  ))}
                </div>
              ))}</PageLoadingBoundary>}
            </div>
          </div>

          {error && (
            <div role="alert" className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 text-xs text-red-400 flex gap-2">
              <AlertTriangle size={13} className="shrink-0" />{error}
            </div>
          )}
          {success && (
            <div role="status" className="bg-emerald-500/10 border border-emerald-500/20 rounded-lg p-3 text-xs text-emerald-400 flex gap-2">
              <Check size={13} /> Work order created and assigned.
            </div>
          )}
        </div>

    </Modal>
  );
}
