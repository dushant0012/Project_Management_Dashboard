import { ProductDataRow, useProductTableSort } from "../table/ProductTableView";
import { compareTableCellValues } from "../../lib/tableSorting";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import { api } from "../../lib/api";
import { TASK_WORKFLOWS, type CustomTask } from "../../types/customTasks";
import ConfirmDeleteModal from "./ConfirmDeleteModal";

export function openCustomSopTask(task: CustomTask) {
  window.dispatchEvent(new CustomEvent("open_custom_sop_task", { detail: { task } }));
}

export function useDepartmentTasks(department: string, enabled = true, refreshKey = 0) {
  const [result, setResult] = useState<{ department: string; tasks: CustomTask[] }>({ department, tasks: [] });
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    window.addEventListener("custom_tasks_updated", refresh);
    window.addEventListener("refreshWorkOrders", refresh);
    return () => {
      window.removeEventListener("custom_tasks_updated", refresh);
      window.removeEventListener("refreshWorkOrders", refresh);
    };
  }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setError("");
    // Use the permission-filtered task API, including every page. Sheet rows
    // are exports; they must never become a second editable copy of a task.
    async function load() {
      try {
        const first = await api.customTasks.list({ department, page: 1, per_page: 100 });
        if (cancelled) return;
        const unique = (tasks: CustomTask[]) => [...new Map(tasks.map(task => [task.id, task])).values()];
        setResult({ department, tasks: unique(first.items) });
        const pageCount = Math.ceil(first.total / 100);
        if (pageCount <= 1) return;
        const rest = await Promise.all(
          Array.from({ length: pageCount - 1 }, (_, index) =>
            api.customTasks.list({ department, page: index + 2, per_page: 100 }),
          ),
        );
        if (cancelled) return;
        setResult({ department, tasks: unique([...first.items, ...rest.flatMap(page => page.items)]) });
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load created tasks");
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [department, enabled, revision, refreshKey]);
  const tasks = useMemo(() => enabled && result.department === department ? result.tasks : [], [enabled, result, department]);
  return { tasks, error: enabled ? error : "", refresh };
}

export const taskFrequency = (task: CustomTask) => task.workflow === "repeated" ? task.recurrence || "Repeated" : TASK_WORKFLOWS.find(item => item.key === task.workflow)?.label || "Custom";

export function filterDepartmentTasks(tasks: CustomTask[], filters: { search?: string; owner?: string; doer?: string; frequency?: string; priority?: string; status?: string }) {
  const norm = (value: string) => value.trim().toLowerCase();
  return tasks.filter(task => {
    const owners = task.assignees.map(owner => norm(owner.name));
    if ([filters.owner, filters.doer].some(value => value && !owners.some(name => name.includes(norm(value))))) return false;
    if (filters.frequency && norm(taskFrequency(task)) !== norm(filters.frequency)) return false;
    if (filters.priority && norm(task.priority) !== norm(filters.priority)) return false;
    if (filters.status && filters.status !== "All") {
      const status = task.status === "completed" ? "done" : ["open", "on_hold"].includes(task.status) ? "pending" : task.status;
      if (status !== filters.status) return false;
    }
    const query = norm(filters.search || "");
    return !query || [task.title, task.display_id, task.description, task.department_name, ...owners, ...task.subtasks.map(sub => sub.title)].some(value => norm(value || "").includes(query));
  });
}

export type DepartmentTaskColumn = "task" | "owner" | "description" | "frequency" | "priority" | "status" | "hours" | "empty";
export const TRACKER_TASK_COLUMNS: DepartmentTaskColumn[] = ["task", "empty", "owner", "empty", "empty", "frequency", "description", "priority"];

const STATUS: Record<string, string> = { open: "Not started", in_progress: "In progress", pending_approval: "In review", on_hold: "On hold", completed: "Done" };

const PRIORITY_STYLES: Record<string, string> = {
  urgent: "bg-red-500/15 text-red-400 border-red-500/25",
  high: "bg-violet-500/15 text-violet-400 border-violet-500/25",
  medium: "bg-blue-500/15 text-blue-400 border-blue-500/25",
  low: "bg-slate-500/15 text-slate-400 border-slate-500/25",
};

const PRIORITY_OPTIONS = [
  { value: "urgent", label: "Urgent" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

function EditablePriorityCell({
  priority,
  canEdit,
  onSave,
}: {
  priority: string;
  canEdit: boolean;
  onSave: (p: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pKey = (priority || "medium").toLowerCase();
  const style = PRIORITY_STYLES[pKey] || PRIORITY_STYLES.medium;
  const label = (priority || "Medium").charAt(0).toUpperCase() + (priority || "Medium").slice(1).toLowerCase();

  if (!canEdit) {
    return (
      <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${style}`}>
        {label}
      </span>
    );
  }

  return (
    <div ref={ref} className="relative inline-flex" onClick={e => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="group inline-flex items-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3"
        title="Click to edit priority"
      >
        <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${style}`}>
          {label}
        </span>
      </button>
      {open && (
        <div className="absolute top-full left-1/2 z-50 mt-1 min-w-[110px] -translate-x-1/2 overflow-hidden rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-xl shadow-black/40">
          {PRIORITY_OPTIONS.map(opt => (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                setOpen(false);
                if (opt.value !== pKey) onSave(opt.label);
              }}
              className="flex w-full items-center justify-center rounded-md px-2 py-1.5 transition-colors hover:bg-dark-bg3"
            >
              <span className={`inline-flex w-full justify-center rounded-md border px-2 py-0.5 text-[10px] font-bold leading-none ${PRIORITY_STYLES[opt.value]}`}>
                {opt.label}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function EditableOwnerCell({
  currentName,
  options,
  canEdit,
  onSave,
  onOpen,
}: {
  currentName: string;
  options: string[];
  canEdit: boolean;
  onSave: (name: string) => void;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const display = currentName || "Unassigned";

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = Array.from(new Set(options)).filter(Boolean);
    if (!q) return list;
    return list.filter(name => name.toLowerCase().includes(q));
  }, [options, search]);
  if (!canEdit) return <span className="text-dark-text2">{display}</span>;

  return (
    <div ref={ref} className="relative inline-flex" onClick={e => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => { onOpen?.(); setOpen(o => !o); }}
        className="group inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-dark-bg3"
        title="Click to edit assignee"
      >
        <span className={currentName ? "text-dark-text2 font-medium" : "text-dark-text3 italic"}>{display}</span>
      </button>
      {open && (
        <div className="absolute top-full left-0 z-50 mt-1 max-h-60 w-52 overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/40">
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search assignee..."
            className="mb-1.5 h-7 w-full rounded border border-dark-border bg-dark-bg3 px-2 text-[11px] text-dark-text outline-none focus:border-indigo-400"
            autoFocus
          />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setSearch("");
              onSave("");
            }}
            className="flex w-full items-center rounded-md px-2 py-1 text-left text-[11px] italic text-dark-text3 hover:bg-dark-bg3"
          >
            Unassigned
          </button>
          {filtered.map(name => (
            <button
              key={name}
              type="button"
              onClick={() => {
                setOpen(false);
                setSearch("");
                if (name !== currentName) onSave(name);
              }}
              className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[11px] font-medium transition-colors hover:bg-dark-bg3 ${name === currentName ? "text-indigo-400 font-bold" : "text-dark-text2"}`}
            >
              <span className="truncate">{name}</span>
            </button>
          ))}
          {search.trim() && !options.some(o => o.toLowerCase() === search.trim().toLowerCase()) && (
            <button
              type="button"
              onClick={() => {
                const newName = search.trim();
                setOpen(false);
                setSearch("");
                onSave(newName);
              }}
              className="mt-1 flex w-full items-center justify-center rounded border border-dashed border-indigo-500/40 bg-indigo-500/10 px-2 py-1 text-[11px] font-bold text-indigo-300 hover:bg-indigo-500/20"
            >
              Assign "{search.trim()}"
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Only table rows: the surrounding department keeps its own table and columns. */
export function DepartmentTaskRows({
  tasks,
  columns,
  trailingColumns = 0,
  departmentName = "",
  ownerOptions = [],
  canEdit = true,
  canOpenDetails = true,
  canDelete = true,
  onUpdateTask,
}: {
  tasks: CustomTask[];
  columns: DepartmentTaskColumn[];
  trailingColumns?: number;
  departmentName?: string;
  ownerOptions?: string[];
  canEdit?: boolean;
  canOpenDetails?: boolean;
  canDelete?: boolean;
  onUpdateTask?: (taskId: number, patch: { priority?: string; recurrence_rule?: string; assignee_name?: string }) => Promise<void>;
}) {
  const permissionRef = useRef({ edit: canEdit, details: canOpenDetails, delete: canEdit && canDelete });
  permissionRef.current = { edit: canEdit, details: canOpenDetails, delete: canEdit && canDelete };
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [deptAssignees, setDeptAssignees] = useState<string[]>([]);
  const [directoryAssignees, setDirectoryAssignees] = useState<{ name: string; departmentId: number | null }[]>([]);
  const [directoryRequested, setDirectoryRequested] = useState(false);
  const allColumns = [...columns, ...Array<DepartmentTaskColumn>(trailingColumns).fill("empty")];
  const cellClass = "border-b border-r border-dark-border/50 px-4 py-3 align-top text-xs text-dark-text2";

  useEffect(() => {
    if (!directoryRequested) return;
    let cancelled = false;
    api.workOrders.assignees()
      .then(users => {
        if (!cancelled && Array.isArray(users)) {
          setDirectoryAssignees(users
            .map(u => ({ name: String((u as any).name || u.username || u.email || ""), departmentId: u.department_id ?? null }))
            .filter(u => u.name));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [directoryRequested]);

  useEffect(() => {
    if (!departmentName) return;
    let cancelled = false;
    api.customTasks.departmentAssignees(departmentName)
      .then(res => {
        if (!cancelled && res?.assignees) setDeptAssignees(res.assignees);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [departmentName]);

  /* A task is assigned within its own department, so the picker offers that
     department's people only: the sheet's owners for it, the section's own
     owners, and directory users whose department is the task's. */
  const ownerOptionsFor = useCallback((departmentId: number) => {
    const inDepartment = directoryAssignees.filter(u => Number(u.departmentId) === Number(departmentId)).map(u => u.name);
    const combined = new Set([...deptAssignees, ...ownerOptions, ...inDepartment]);
    return Array.from(combined).filter(Boolean).sort((a, b) => a.localeCompare(b));
  }, [deptAssignees, directoryAssignees, ownerOptions]);

  const [taskToDelete, setTaskToDelete] = useState<CustomTask | null>(null);
  useEffect(() => { if (!canEdit || !canDelete) setTaskToDelete(null); }, [canEdit, canDelete]);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const handleSavePriority = async (task: CustomTask, newPriority: string) => {
    if (!permissionRef.current.edit) return;
    if (onUpdateTask) {
      await onUpdateTask(task.id, { priority: newPriority });
    } else {
      await api.customTasks.update(task.id, { priority: newPriority });
      window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
    }
  };

  const handleSaveOwner = async (task: CustomTask, newOwner: string) => {
    if (!permissionRef.current.edit) return;
    if (onUpdateTask) {
      await onUpdateTask(task.id, { assignee_name: newOwner });
    } else {
      await api.customTasks.update(task.id, { assignee_name: newOwner });
      window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
    }
  };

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
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete task");
    } finally {
      setDeleteLoading(false);
    }
  };

  const tableSort = useProductTableSort();
  const orderedTasks = tableSort ? [...tasks].sort((left, right) => {
    const column = allColumns[tableSort.index];
    const value = (task: CustomTask) => column === "task" ? task.title : column === "owner" ? task.assignees.map(person => person.name).join(" ") : String((task as unknown as Record<string, unknown>)[column] ?? "");
    return compareTableCellValues(value(left), value(right)) * (tableSort.direction === "asc" ? 1 : -1);
  }) : tasks;
  return <>
    {orderedTasks.map(task => <Fragment key={task.id}>
      <ProductDataRow data-created-task-id={task.id} className="group bg-dark-bg2 hover:bg-dark-bg3/50 h-10">
        {allColumns.map((column, index) => <td key={index} data-sop-align={column === "task" ? "start" : undefined} className={`${cellClass} ${column === "task" ? "sticky left-0 z-20 bg-dark-bg2 group-hover:bg-dark-bg3 min-w-[280px]" : ""}`}>
          {column === "task" ? <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              {task.subtasks.length > 0 && <button type="button" aria-label={`${expanded.has(task.id) ? "Collapse" : "Expand"} ${task.title}`} aria-expanded={expanded.has(task.id)} className="mt-0.5 rounded p-0.5 text-dark-text3 hover:text-dark-accent" onClick={() => setExpanded(current => { const next = new Set(current); next.has(task.id) ? next.delete(task.id) : next.add(task.id); return next; })}>{expanded.has(task.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>}
              <div className="min-w-0"><button type="button" disabled={!canOpenDetails} onClick={() => { if (permissionRef.current.details) openCustomSopTask(task); }} className="text-left font-semibold leading-5 text-dark-text hover:text-dark-accent">{task.title}</button>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-dark-text3"><span>{task.display_id}</span><span>{TASK_WORKFLOWS.find(item => item.key === task.workflow)?.label}</span><span className={task.status === "completed" ? "text-emerald-600" : "text-dark-accent"}>{STATUS[task.status] || task.status}</span></div>
                {task.deadline && <div className="mt-1 text-[10px] text-dark-text3">Due {new Date(task.deadline).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</div>}
              </div>
            </div>
            {canEdit && canDelete && (
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  void handleDeleteTask(task);
                }}
                title="Delete task"
                className="shrink-0 rounded p-1 text-dark-text3 opacity-0 transition-opacity hover:bg-rose-500/15 hover:text-rose-400 group-hover:opacity-100"
              >
                <Trash2 size={13} />
              </button>
            )}
          </div> : column === "owner" ? (
            <EditableOwnerCell
              key={String(canEdit)}
              currentName={task.assignees.map(a => a.name).filter(Boolean).join(", ") || (task as any).assignee_name || (task as any).owner || ""}
              options={ownerOptionsFor(task.department_id)}
              canEdit={canEdit}
              onOpen={() => setDirectoryRequested(true)}
              onSave={newOwner => handleSaveOwner(task, newOwner)}
            />
          ) : column === "description" ? <span className="block max-w-full truncate" title={task.description}>{task.description || "—"}</span>
            : column === "frequency" ? taskFrequency(task)
            : column === "priority" ? (
              <EditablePriorityCell
                key={String(canEdit)}
                priority={task.priority}
                canEdit={canEdit}
                onSave={newP => handleSavePriority(task, newP)}
              />
            ) : column === "status" ? <button type="button" disabled={!canOpenDetails} onClick={() => { if (permissionRef.current.details) openCustomSopTask(task); }} className="rounded-md bg-indigo-500/10 px-2.5 py-1 text-[11px] text-dark-accent">{STATUS[task.status] || task.status}</button>
            : column === "hours" ? task.workflow === "hourly" ? `${task.expected_hours}h` : "—"
            : <span className="text-dark-text3">—</span>}
        </td>)}
      </ProductDataRow>
      {expanded.has(task.id) && task.subtasks.map(sub => <ProductDataRow key={`sub-${sub.id}`} className="bg-dark-bg3/30 h-10">
        {allColumns.map((column, index) => <td key={index} data-sop-align={column === "task" ? "start" : undefined} data-sop-indent={column === "task" || undefined} className={`${cellClass} ${column === "task" ? "sticky left-0 z-10 bg-dark-bg2 pl-10" : ""}`}>
          {column === "task" ? <button type="button" disabled={!canOpenDetails} onClick={() => { if (permissionRef.current.details) openCustomSopTask(task); }} className={`text-left hover:text-dark-accent ${sub.is_completed ? "text-dark-text3 line-through" : "text-dark-text"}`}><span className="mr-2 text-dark-text3">↳</span>{sub.title}</button>
            : column === "owner" ? sub.assignee_name || "Unassigned"
            : column === "status" ? sub.is_completed ? "Done" : "Not started"
            : column === "priority" ? <span className="capitalize">{sub.priority || task.priority}</span>
            : column === "description" ? <span className="text-dark-text3">{sub.is_completed ? "Completed" : "Not started"}{sub.deadline ? ` · Due ${new Date(sub.deadline).toLocaleDateString()}` : ""}</span>
            : <span className="text-dark-text3">—</span>}
        </td>)}
      </ProductDataRow>)}
    </Fragment>)}
    <ConfirmDeleteModal
      isOpen={canEdit && canDelete && !!taskToDelete}
      taskTitle={taskToDelete?.title || ""}
      loading={deleteLoading}
      error={deleteError}
      onConfirm={confirmDelete}
      onCancel={() => { if (!deleteLoading) setTaskToDelete(null); }}
    />
  </>;
}
