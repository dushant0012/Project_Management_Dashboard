import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { FilterDropdown } from "../custom-pages/Filters";
import { CustomDropdown } from "../ui/CustomDropdown";
import { useTeamSearch } from "../teamAutomationFilters";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowUpRight, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Circle, ClipboardList, Clock3, Layers, ListChecks, Plus, RefreshCw, Repeat2, Search, Sparkles, Trash2 } from "lucide-react";
import { api } from "../../lib/api";
import { TASK_WORKFLOWS, type CustomTask, type CustomTaskList, type TaskWorkflow } from "../../types/customTasks";
import { openCustomSopTask } from "./DepartmentTaskRows";
import ConfirmDeleteModal from "./ConfirmDeleteModal";

const ICONS = { hourly: Clock3, custom: Sparkles, repeated: Repeat2, multi: Layers };
const STATUS = [
  { value: "open", label: "Not started", tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
  { value: "in_progress", label: "In progress", tone: "bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300" },
  { value: "pending_approval", label: "In review", tone: "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300" },
  { value: "on_hold", label: "On hold", tone: "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" },
  { value: "completed", label: "Completed", tone: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
];
const CONTROL = "h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text2";

function dueDate(value: string | null) {
  if (!value) return "No due date";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "No due date" : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
function workflowDetail(task: CustomTask) {
  if (task.workflow === "hourly") return `${task.expected_hours}h planned`;
  if (task.workflow === "repeated") return `${task.recurrence || "Recurring"} schedule`;
  if (task.workflow === "multi") return `${task.output_done} / ${task.output_target} outputs`;
  return "Custom scope";
}

function CustomTaskAssigneeCell({
  task,
  busy,
  onSave,
}: {
  task: CustomTask;
  busy: boolean;
  onSave: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const handleOpen = async () => {
    if (busy || !task.permissions.update) return;
    setOpen(prev => !prev);
    if (!open) {
      setLoading(true);
      try {
        const [deptRes, userRows] = await Promise.all([
          task.department_name ? api.customTasks.departmentAssignees(task.department_name).catch(() => null) : Promise.resolve(null),
          api.workOrders.assignees().catch(() => []),
        ]);
        const names = new Set<string>();
        if (deptRes?.assignees) {
          deptRes.assignees.forEach((n: string) => names.add(n));
        }
        // Only people in this task's department: the directory row carries the
        // same department id the task was created under.
        if (Array.isArray(userRows)) {
          userRows.forEach((u: any) => {
            if (Number(u.department_id) !== Number(task.department_id)) return;
            const name = String(u.name || u.email || "").trim();
            if (name) names.add(name);
          });
        }
        setOptions(Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b)));
      } catch {
        // ignore
      } finally {
        setLoading(false);
      }
    }
  };

  const currentNames = task.assignees.map(a => a.name).join(", ");
  const display = currentNames || "Unassigned";

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = Array.from(new Set(options)).filter(Boolean);
    if (!q) return list;
    return list.filter(n => n.toLowerCase().includes(q));
  }, [options, search]);

  return (
    <div ref={ref} className="relative inline-flex" onClick={e => e.stopPropagation()}>
      <button
        type="button"
        onClick={handleOpen}
        disabled={busy || !task.permissions.update}
        className="group flex items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-slate-100 disabled:opacity-70 dark:hover:bg-dark-bg3"
        title={task.permissions.update ? "Click to change assignee" : undefined}
      >
        {task.assignees.length ? (
          <div className="flex items-center gap-2">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-indigo-50 text-[9px] font-semibold text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
              {task.assignees[0].name.split(" ").map(n => n[0]).slice(0, 2).join("")}
            </span>
            <span className="max-w-[110px] truncate text-slate-700 dark:text-dark-text2" title={currentNames}>
              {currentNames}
            </span>
          </div>
        ) : (
          <span className="text-slate-400 italic">Unassigned</span>
        )}
      </button>
      {open && (
        <div className="absolute top-full left-0 z-50 mt-1 max-h-60 w-52 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2 shadow-xl shadow-slate-900/10 dark:border-dark-border dark:bg-dark-bg2">
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search assignee..."
            className="mb-1.5 h-7 w-full rounded border border-slate-200 bg-slate-50 px-2 text-[11px] text-slate-800 outline-none focus:border-indigo-500 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text"
            autoFocus
          />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setSearch("");
              onSave("");
            }}
            className="flex w-full items-center rounded-md px-2 py-1 text-left text-[11px] italic text-slate-400 hover:bg-slate-100 dark:hover:bg-dark-bg3"
          >
            Unassigned
          </button>
          {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="assignees" kind="list" rows={3} />}>{loading ? null : !filtered.length && !search.trim() ? (
            <div className="px-2 py-2 text-center text-[10px] text-slate-400 dark:text-dark-text3">No one in {task.department_name || "this department"} yet</div>
          ) : (
            filtered.map(name => (
              <button
                key={name}
                type="button"
                onClick={() => {
                  setOpen(false);
                  setSearch("");
                  onSave(name);
                }}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[11px] font-medium transition-colors hover:bg-slate-100 dark:hover:bg-dark-bg3 ${name === currentNames ? "text-indigo-600 font-bold dark:text-indigo-400" : "text-slate-700 dark:text-dark-text2"}`}
              >
                <span className="truncate">{name}</span>
              </button>
            ))
          )}</PageLoadingBoundary>}
          {search.trim() && !options.some(o => o.toLowerCase() === search.trim().toLowerCase()) && (
            <button
              type="button"
              onClick={() => {
                const newName = search.trim();
                setOpen(false);
                setSearch("");
                onSave(newName);
              }}
              className="mt-1 flex w-full items-center justify-center rounded border border-dashed border-indigo-300 bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"
            >
              Assign "{search.trim()}"
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface Props {
  department?: string;
  compact?: boolean;
  canCreate: boolean;
  onCreate: (workflow?: TaskWorkflow) => void;
  refreshKey: number;
  /** The page header owns Refresh / New task (the SOP tabs keep them there). */
  hideActions?: boolean;
  inlineSearch?: boolean;
  canOpenDetails?: boolean;
  canEditTasks?: boolean;
  canDeleteTasks?: boolean;
  canViewWorkflow?: (workflow: TaskWorkflow | "") => boolean;
}

export default function CustomTaskRegister({ department = "", compact = false, canCreate, onCreate, refreshKey, hideActions = false, inlineSearch = false,
  canOpenDetails = true, canEditTasks = true, canDeleteTasks = true, canViewWorkflow,
}: Props) {
  const [storedData, setData] = useState<CustomTaskList | null>(null);
  const [dataWorkflow, setDataWorkflow] = useState<TaskWorkflow | "" | undefined>(undefined);
  const [departments, setDepartments] = useState<{ id: number; name: string }[]>([]);
  const [requestedWorkflow, setWorkflow] = useState<TaskWorkflow | "">("");
  const workflows = [{ key: "" as const, label: "All tasks" }, ...TASK_WORKFLOWS].filter(item => canViewWorkflow?.(item.key) !== false);
  const workflow = workflows.some(item => item.key === requestedWorkflow) ? requestedWorkflow : workflows[0]?.key;
  const hasWorkflowAccess = workflow !== undefined;
  const data = hasWorkflowAccess && workflow === dataWorkflow ? storedData : null;
  const permissionRef = useRef({ edit: canEditTasks && hasWorkflowAccess, delete: canDeleteTasks && hasWorkflowAccess, details: canOpenDetails && hasWorkflowAccess });
  permissionRef.current = { edit: canEditTasks && hasWorkflowAccess, delete: canDeleteTasks && hasWorkflowAccess, details: canOpenDetails && hasWorkflowAccess };
  useEffect(() => { if (workflow !== undefined && workflow !== requestedWorkflow) setWorkflow(workflow); }, [workflow, requestedWorkflow]);
  const { search, setSearch, grouped } = useTeamSearch();
  const [query, setQuery] = useState("");
  const [selectedDepartment, setSelectedDepartment] = useState("");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [assignee, setAssignee] = useState("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [taskToDelete, setTaskToDelete] = useState<CustomTask | null>(null);
  useEffect(() => { setTaskToDelete(null); }, [workflow]);
  useEffect(() => { if (!canDeleteTasks || workflow === undefined) setTaskToDelete(null); }, [canDeleteTasks, workflow]);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [nonce, setNonce] = useState(0);
  const requestId = useRef(0);
  const refresh = useCallback(() => setNonce(n => n + 1), []);
  useEffect(() => { let alive = true; api.customTasks.departments().then(rows => { if (alive) setDepartments(rows); }).catch(() => {}); return () => { alive = false; }; }, []);
  useEffect(() => { const timer = window.setTimeout(() => { setQuery(search.trim()); setPage(1); }, 250); return () => window.clearTimeout(timer); }, [search]);
  useEffect(() => { setPage(1); setAssignee(""); setSelectedDepartment(""); }, [department]);
  useEffect(() => {
    const id = ++requestId.current;
    if (workflow === undefined) { setData(null); setLoading(false); return; }
    setLoading(true);
    api.customTasks.list({ department: department || selectedDepartment, workflow, search: query, status, priority, ...(assignee ? { assignee_id: Number(assignee) } : {}), page, per_page: compact ? 10 : 25 })
      .then(result => { if (id === requestId.current) { setDataWorkflow(workflow); setData(result); setError(""); if (!result.items.length && result.total && page > 1) setPage(1); } })
      .catch(err => { if (id === requestId.current) setError(err instanceof Error ? err.message : "Could not load tasks"); })
      .finally(() => { if (id === requestId.current) setLoading(false); });
    return () => { requestId.current++; };
  }, [department, selectedDepartment, workflow, query, status, priority, assignee, page, compact, nonce, refreshKey]);
  useEffect(() => {
    const updated = (event: Event) => {
      const next = (event as CustomEvent<{ workflow?: TaskWorkflow }>).detail?.workflow;
      if (next) { setWorkflow(next); setPage(1); }
      refresh();
    };
    window.addEventListener("custom_tasks_updated", updated);
    window.addEventListener("refreshWorkOrders", refresh);
    return () => { window.removeEventListener("custom_tasks_updated", updated); window.removeEventListener("refreshWorkOrders", refresh); };
  }, [refresh]);
  useEffect(() => {
    if (!data?.items.some(task => task.sync_status === "pending")) return;
    const timer = window.setTimeout(refresh, 8000);
    return () => window.clearTimeout(timer);
  }, [data, refresh]);

  async function mutate(id: number, action: () => Promise<unknown>) {
    if (!permissionRef.current.edit) return;
    setBusy(id); setError("");
    try { await action(); window.dispatchEvent(new CustomEvent("custom_tasks_updated")); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not update task"); }
    finally { setBusy(null); }
  }

  const handleDeleteTask = (task: CustomTask) => {
    if (!permissionRef.current.delete) return;
    setDeleteError("");
    setTaskToDelete(task);
  };

  const confirmDelete = async () => {
    if (!taskToDelete || !permissionRef.current.delete) return;
    setDeleteLoading(true);
    setDeleteError("");
    try {
      await api.customTasks.delete(taskToDelete.id);
      window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
      window.dispatchEvent(new CustomEvent("refreshWorkOrders"));
      setTaskToDelete(null);
      refresh();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete task");
    } finally {
      setDeleteLoading(false);
    }
  };
  const filtered = !!(query || selectedDepartment || status || priority || assignee || workflow);
  const pages = Math.max(1, Math.ceil((data?.total || 0) / (compact ? 10 : 25)));

  return (
    <section aria-label={compact ? "Department created tasks" : "Custom task workspace"} className={`min-w-0 ${compact ? "mb-5 shrink-0" : "flex min-h-0 flex-1 flex-col"}`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2"><span className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300"><ListChecks size={17} /></span><h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-dark-text">{compact ? "Created tasks" : "Team task workspace"}</h2><span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-dark-bg3 dark:text-dark-text3">{data?.total ?? 0}</span></div>
        </div>
        <div className={hideActions ? "hidden" : "flex items-center gap-2"}><button className={`${CONTROL} flex items-center gap-2`} onClick={refresh} aria-label="Refresh created tasks" aria-busy={loading} disabled={loading}><RefreshCw size={13} /> {loading ? "Refreshing…" : "Refresh"} </button>{canCreate && <button onClick={() => onCreate(workflow || undefined)} className="flex h-9 items-center gap-2 rounded-lg bg-indigo-600 px-3.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"><Plus size={14} />New task</button>}</div>
      </div>

      <div className={`flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2 ${compact ? "" : "flex-1"}`}>
        <div role="tablist" aria-label="Workflow type" className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 px-4 pt-2 dark:border-dark-border">
          {workflows.map(item => {
            const Icon = item.key ? ICONS[item.key] : ListChecks;
            return <button key={item.key} role="tab" aria-selected={workflow === item.key} onClick={() => { setWorkflow(item.key); setPage(1); }} className={`inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-xs font-medium transition ${workflow === item.key ? "border-indigo-600 text-indigo-600 dark:text-indigo-300" : "border-transparent text-slate-500 hover:text-slate-800 dark:text-dark-text3 dark:hover:text-dark-text"}`}><Icon size={14} />{item.label}<span className={`rounded px-1.5 py-0.5 text-[10px] ${workflow === item.key ? "bg-indigo-50 dark:bg-indigo-500/15" : "bg-slate-100 dark:bg-dark-bg3"}`}>{item.key ? data?.workflow_counts[item.key] ?? 0 : Object.values(data?.workflow_counts || {}).reduce((a, b) => a + b, 0)}</span></button>;
          })}
        </div>
        <div className="tdo-query-controls flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-100 p-3 dark:border-dark-border">
          {(!grouped || inlineSearch) && <div className="relative w-56 max-w-full">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
            <input id={inlineSearch ? "team-automation-search" : undefined} type="search" aria-label="Search created tasks"
              value={search} onChange={event => setSearch(event.target.value)} placeholder="Search tasks or task ID..." className="input-field h-9 w-full pl-8 text-xs" />
          </div>}
          {!department && <CustomDropdown appearance="input" ariaLabel="Filter department" value={selectedDepartment}
            onChange={value => { setSelectedDepartment(value); setPage(1); }} className="w-[150px]" portal matchTriggerWidth searchable={departments.length > 8}
            options={[{ value: "", label: "All departments" }, ...departments.map(({ name }) => ({ value: name, label: name }))]} />}
          <CustomDropdown appearance="input" ariaLabel="Filter assignee" value={assignee}
            onChange={value => { setAssignee(value); setPage(1); }} className="w-[150px]" portal matchTriggerWidth searchable={(data?.assignees.length ?? 0) > 8}
            options={[{ value: "", label: "All assignees" }, ...(data?.assignees ?? []).map(({ id, name }) => ({ value: String(id), label: name }))]} />
          <CustomDropdown appearance="input" ariaLabel="Filter status" value={status}
            onChange={value => { setStatus(value); setPage(1); }} className="w-[150px]" portal matchTriggerWidth
            options={[{ value: "", label: "All statuses" }, ...STATUS]} />
          <CustomDropdown appearance="input" ariaLabel="Filter priority" value={priority}
            onChange={value => { setPriority(value); setPage(1); }} className="w-[150px]" portal matchTriggerWidth
            options={[{ value: "", label: "All priorities" }, ...["Low", "Medium", "High", "Urgent"].map(label => ({ value: label.toLowerCase(), label }))]} />
        </div>
        {error && <div role="alert" className="flex items-center gap-2 border-b border-rose-100 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"><AlertCircle size={14} />{error}<button className="ml-auto underline" onClick={refresh}>Try again</button></div>}
        <PageLoadingBoundary compact={compact} loading={loading && !data?.items.length} error={!!error} skeleton={<BodySkeleton name="created tasks" kind="table" labels={["Task / Subtask", "Department", "Assigned to", "Status", "Priority", "Due date", "Progress", ""]} rows={5} />}><div className={`min-h-0 overflow-auto ${compact ? "max-h-[360px]" : "flex-1"}`} aria-busy={loading}>
          <ColorableTable id="CustomTaskRegister-1"><table className="w-full min-w-[1040px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-dark-bg2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-dark-text3"><tr>{["Task / Subtask", "Department", "Assigned to", "Status", "Priority", "Due date", workflow === "hourly" ? "Hours / Progress" : workflow === "repeated" ? "Schedule / Progress" : workflow === "multi" ? "Outputs / Progress" : "Progress", ""].map((h, i) => <th key={i} scope="col" className={`border-b-2 border-dark-border px-2 py-2.5 ${i === 0 ? "w-[32%] min-w-[280px]" : "whitespace-nowrap"}`}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-dark-border/50">
              {data?.items.map(task => {
                const Icon = ICONS[task.workflow];
                const completed = task.subtasks.filter(s => s.is_completed).length;
                const progress = task.status === "completed" ? 100 : task.workflow === "multi" && task.output_target ? Math.min(100, Math.round(task.output_done / task.output_target * 100)) : task.subtasks.length ? Math.round(completed / task.subtasks.length * 100) : 0;
                const tone = STATUS.find(s => s.value === task.status) || STATUS[0];
                const overdue = task.status !== "completed" && !!task.deadline && new Date(task.deadline).getTime() < Date.now();
                return <Fragment key={task.id}>
                  <tr className="group hover:bg-dark-bg3/50 h-10">
                    <td className="px-2 py-2"><div className="flex items-start gap-2.5"><button aria-label={`${expanded.has(task.id) ? "Collapse" : "Expand"} ${task.title}`} aria-expanded={expanded.has(task.id)} className="mt-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-dark-bg3" onClick={() => setExpanded(current => { const next = new Set(current); if (next.has(task.id)) next.delete(task.id); else next.add(task.id); return next; })}>{expanded.has(task.id) ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button><div className="min-w-0"><button disabled={!canOpenDetails} onClick={() => { if (permissionRef.current.details) openCustomSopTask(task); }} className="text-left text-[13px] font-semibold leading-5 text-slate-800 hover:text-indigo-600 dark:text-dark-text">{task.title}</button><div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-400 dark:text-dark-text3"><span>{task.display_id}</span><span>·</span><span className="inline-flex items-center gap-1"><Icon size={11} />{TASK_WORKFLOWS.find(w => w.key === task.workflow)?.label}</span>{task.subtasks.length > 0 && <span className="inline-flex items-center gap-1"><ListChecks size={11} />{completed}/{task.subtasks.length}</span>}<span title={task.sync_status === "failed" ? "Worksheet sync failed" : task.sync_status === "pending" ? "Saving to department worksheet and Track Logs" : "Both worksheets are up to date"} className={`h-1.5 w-1.5 rounded-full ${task.sync_status === "synced" ? "bg-emerald-400" : task.sync_status === "failed" ? "bg-rose-400" : "animate-pulse bg-amber-400"}`} /></div></div></div></td>
                    <td className="px-2 py-2"><span className="inline-block rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2">{task.department_name}</span></td>
                    <td className="px-2 py-2 text-slate-600 dark:text-dark-text2">
                      <CustomTaskAssigneeCell
                        key={String(canEditTasks)}
                        task={task}
                        busy={!canEditTasks || busy === task.id}
                        onSave={name => void mutate(task.id, () => api.customTasks.update(task.id, { assignee_name: name }))}
                      />
                    </td>
                    <td className="px-2 py-2"><FilterDropdown aria-label={`Status of ${task.title}`} value={task.status} disabled={!canEditTasks || !task.permissions.update_status || busy === task.id} onChange={e => void mutate(task.id, () => api.workOrders.updateStatus(task.id, { status: e.target.value }))} className={`max-w-[124px] rounded-md border-0 px-2 py-1.5 text-[11px] font-medium outline-none disabled:appearance-none ${tone.tone}`}>{STATUS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</FilterDropdown></td>
                    <td className="px-2 py-2">
                      <FilterDropdown
                        aria-label={`Priority of ${task.title}`}
                        value={(task.priority || "medium").toLowerCase()}
                        disabled={!canEditTasks || !task.permissions.update || busy === task.id}
                        onChange={e => void mutate(task.id, () => api.customTasks.update(task.id, { priority: e.target.value }))}
                        className={`max-w-[110px] rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium outline-none capitalize dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text ${task.priority?.toLowerCase() === "urgent" ? "text-rose-600 font-semibold" : task.priority?.toLowerCase() === "high" ? "text-amber-600 font-semibold" : "text-slate-600 dark:text-dark-text2"}`}
                      >
                        {["Low", "Medium", "High", "Urgent"].map(p => (
                          <option key={p} value={p.toLowerCase()}>{p}</option>
                        ))}
                      </FilterDropdown>
                    </td>
                    <td className={`whitespace-nowrap px-2 py-2 ${overdue ? "text-rose-600 dark:text-rose-300" : "text-slate-600 dark:text-dark-text2"}`}>{dueDate(task.deadline)}{overdue && <div className="mt-1 text-[10px] font-medium">Overdue</div>}</td>
                    <td className="px-2">
                      <div className="flex items-center gap-1">
                        <button aria-label={`Open ${task.title}`} disabled={!canOpenDetails} onClick={() => { if (permissionRef.current.details) openCustomSopTask(task); }} title="Open task details" className="rounded-md p-1.5 text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/15"><ArrowUpRight size={16} /></button>
                        <button aria-label={`Delete ${task.title}`} onClick={() => void handleDeleteTask(task)} disabled={!canDeleteTasks || busy === task.id} title="Delete task" className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"><Trash2 size={16} /></button>
                      </div>
                    </td>
                  </tr>
                  {expanded.has(task.id) && <tr><td colSpan={8} className="bg-slate-50/60 px-6 py-4 dark:bg-dark-bg3/30"><div className="ml-3 border-l-2 border-indigo-200 pl-5 dark:border-indigo-500/30">
                    {task.description && <p className="mb-3 max-w-4xl whitespace-pre-wrap text-xs leading-5 text-slate-600 dark:text-dark-text2">{task.description}</p>}
                    <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-dark-text3"><ListChecks size={13} />Subtasks<span>{completed} of {task.subtasks.length} complete</span></div>
                    {task.subtasks.length ? <div className="divide-y divide-slate-200/70 dark:divide-dark-border">{task.subtasks.map(sub => <div key={sub.id} className="flex items-center gap-3 py-2.5"><input type="checkbox" aria-label={`Complete ${sub.title}`} checked={!!sub.is_completed} disabled={!canEditTasks || !task.permissions.subtask || busy === task.id} onChange={e => void mutate(task.id, () => api.workOrders.subtasks.update(task.id, sub.id, { is_completed: e.target.checked }))} className="h-3.5 w-3.5 rounded accent-indigo-600" /><span className={`flex-1 text-xs ${sub.is_completed ? "text-slate-400 line-through" : "text-slate-700 dark:text-dark-text2"}`}>{sub.title}</span><span className="text-[11px] text-slate-500 dark:text-dark-text3">{sub.assignee_name || "Unassigned"}</span><span className="min-w-[100px] text-right text-[11px] text-slate-500 dark:text-dark-text3">{dueDate(sub.deadline)}</span><span className="w-[76px] text-right text-[10px] text-slate-500 dark:text-dark-text3">{sub.is_completed ? "Completed" : "Not started"}</span></div>)}</div> : <p className="py-2 text-xs text-slate-400">No subtasks yet. Open the task to add the next steps.</p>}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 text-[10px] text-slate-500 dark:border-dark-border dark:text-dark-text3"><span>Created by {task.created_by_name || "team member"} · {dueDate(task.created_at)}{task.style ? ` · Style ${task.style}` : ""}</span><span className="inline-flex items-center gap-2">{task.sync_status === "synced" ? <><CheckCircle2 size={12} className="text-emerald-500" />Department sheet and Track Logs synced</> : task.sync_status === "pending" ? <><RefreshCw size={12} />Syncing worksheets</> : <><AlertCircle size={12} className="text-rose-500" />{!task.department_synced && !task.log_synced ? "Worksheets" : !task.department_synced ? "Department sheet" : "Track Logs"} sync failed{canEditTasks && task.permissions.update && <button onClick={() => void mutate(task.id, () => api.customTasks.retrySync(task.id))} className="font-semibold text-indigo-600 dark:text-indigo-300">Retry</button>}</>}</span></div>
                  </div></td></tr>}
                </Fragment>;
              })}
            </tbody>
          </table></ColorableTable>
          {!data?.items.length && <div className="sticky left-0 flex min-h-[230px] flex-col items-center justify-center px-6 py-10 text-center"><span className="mb-3 grid h-12 w-12 place-items-center rounded-xl bg-indigo-50 text-indigo-500 dark:bg-indigo-500/15"><ClipboardList size={23} /></span><p className="text-sm font-semibold text-slate-800 dark:text-dark-text">{loading ? "Loading your tasks..." : error ? "Tasks could not be loaded" : filtered ? "No tasks match these filters" : "Your team's work, organized"}</p><p className="mt-1.5 max-w-sm text-xs leading-5 text-slate-500 dark:text-dark-text3">{filtered ? "Adjust the filters to find the task you need." : "Create a task, assign a department, and break the work into clear steps."}</p>{!loading && canCreate && <button onClick={() => onCreate(workflow || undefined)} className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-300"><Plus size={14} />Create a task</button>}</div>}
        </div></PageLoadingBoundary>
        <div className="flex shrink-0 items-center justify-between border-t border-slate-200 px-4 py-3 text-[11px] text-slate-500 dark:border-dark-border dark:text-dark-text3"><span>{data?.total || 0} tasks · {workflow ? TASK_WORKFLOWS.find(w => w.key === workflow)?.label : "All workflows"}</span><div className="flex items-center gap-3"><button aria-label="Previous task page" disabled={page <= 1} onClick={() => setPage(p => p - 1)} className="tdo-pager-btn"><ChevronLeft size={14} /></button><span>Page {page} of {pages}</span><button aria-label="Next task page" disabled={page >= pages} onClick={() => setPage(p => p + 1)} className="tdo-pager-btn"><ChevronRight size={14} /></button></div></div>
      </div>

      <ConfirmDeleteModal
        isOpen={canDeleteTasks && workflow !== undefined && Boolean(taskToDelete)}
        taskTitle={taskToDelete?.title || ""}
        loading={deleteLoading}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => { if (!deleteLoading) setTaskToDelete(null); }}
      />
    </section>
  );
}
