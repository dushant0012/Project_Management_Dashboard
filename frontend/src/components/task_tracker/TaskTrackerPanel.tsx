/**
 * Task Tracker — main container view (doc §18, §4, §14, §15).
 *
 * The single owner of filter state and the view toggle. Every control the
 * toolbar exposes is serialised into one `TaskFilters` object and sent to the
 * API, so filtering happens in SQL — an employee never receives a row they are
 * not allowed to see. Server-side section guards (the `sections` array on each
 * task detail) decide what the detail modal can even load.
 *
 * Managers/admins additionally get the §14/§15 Management Exception Panel,
 * driven by the two endpoints that own those numbers.
 */
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Kanban, List, Plus, ShieldAlert } from "lucide-react";
import {
  type Task,
  type TaskFilters,
  type TaskStatus,
  type FilterMeta,
  TaskApiError,
} from "../../store/taskTrackerApi";
import {
  useGetManagementExceptionsQuery,
  useGetTaskMetaQuery,
  useGetTasksQuery,
  useGetWorkloadMetricsQuery,
  useUpdateTaskStatusMutation,
} from "../../store/taskTrackerHooks";
import ManagementExceptionPanel from "./ManagementExceptionPanel";
import TaskDetailsModal from "./TaskDetailsModal";
import TaskFilterToolbar from "./TaskFilterToolbar";
import TaskKanbanView from "./TaskKanbanView";
import TaskTableView from "./TaskTableView";
import TaskTrackerEmptyState from "./TaskTrackerEmptyState";
import CreateTaskModal from "./modals/CreateTaskModal";
import { PageLoadError } from "../ui/PageLoader";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";

type ViewMode = "table" | "kanban";

/* One page of rows. Big enough that most filtered views need no paging at all,
   small enough that the first paint is not waiting on a thousand rows. */
const PAGE_SIZE = 100;

const DEFAULTS: TaskFilters = {
  sort: "updated_at",
  direction: "desc",
  limit: PAGE_SIZE,
  offset: 0,
};

const TOGGLE =
  "px-2 py-1 text-[10px] rounded border flex items-center gap-1 transition-colors " +
  "disabled:opacity-50";

export default function TaskTrackerPanel() {
  const metaQuery = useGetTaskMetaQuery();
  const meta = metaQuery.data;

  const [filters, setFilters] = useState<TaskFilters>(DEFAULTS);
  const [view, setView] = useState<ViewMode>("table");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const emptyMeta: FilterMeta = {
    statuses: [],
    priorities: ["Low", "Medium", "High", "Urgent"],
    sync_statuses: ["Synced", "Syncing", "Sync Failed", "Data Validation Failed"],
    evidence_kinds: ["screenshot", "video", "document", "sheet", "shopify", "other"],
    tags: { process: [], store: [], channel: [], system: [], role: [] },
    departments: [],
    templates: [],
    assignees: [],
    transition_matrix: [],
    thresholds: {
      overload_active: 0,
      overload_overdue: 0,
      stalled_after_days: 0,
      escalation_ageing_days: 0,
    },
    my_role: "admin",
    my_id: 0,
  };

  /* Paging by widening the window from row 0 rather than fetching page N and
     stitching it on. Refetching what is already on screen costs a few hundred
     rows, and buys the guarantee that a task which changed status between pages
     cannot appear twice or vanish into a gap. */
  const [pages, setPages] = useState(1);
  const pagedFilters: TaskFilters = { ...filters, limit: pages * PAGE_SIZE, offset: 0 };
  const tasksQuery = useGetTasksQuery(pagedFilters);

  /* Any change to the filters themselves means a different result set, so the
     window collapses back to one page. */
  const filterKey = JSON.stringify({ ...filters, limit: undefined, offset: undefined });
  useEffect(() => {
    setPages(1);
  }, [filterKey]);

  /* §14/§15 — manager-only. The endpoints themselves reject employees (403), so
     the `enabled` flag here is only about not making a request that is certain
     to be refused; the authorisation lives on the server. It stays disabled
     until meta has loaded, because until then the role is unknown. */
  const isManager = meta?.my_role === "manager" || meta?.my_role === "admin";
  const exceptionsQuery = useGetManagementExceptionsQuery(null, isManager);
  const workloadQuery = useGetWorkloadMetricsQuery(null, isManager);

  const { mutate: setStatus, error: setStatusError, isLoading: setStatusBusy } =
    useUpdateTaskStatusMutation();

  /* The toolbar's search box writes on every keystroke; debounce it so a
     search does not fire a request per character. */
  const searchTimer = useRef<number | null>(null);
  const [searchInput, setSearchInput] = useState("");
  useEffect(() => {
    if (searchTimer.current) window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => {
      setFilters((current) =>
        current.q === searchInput.trim() ? current : { ...current, q: searchInput.trim() || undefined, offset: 0 },
      );
    }, 350);
    return () => {
      if (searchTimer.current) window.clearTimeout(searchTimer.current);
    };
  }, [searchInput]);

  const onFiltersChange = (next: TaskFilters) => {
    setFilters(next);
    setSearchInput(next.q || "");
  };

  const refresh = () => {
    metaQuery.refetch();
    tasksQuery.refetch();
    if (isManager) {
      exceptionsQuery.refetch();
      workloadQuery.refetch();
    }
  };

  const openTask = (task: Task) => setSelectedId(task.id);

  /* Kanban drop → the same guarded endpoint the modal uses. Refusals (403 /
     409 / 422) are surfaced instead of swallowed, then the list is reloaded so
     the board reflects server truth either way. */
  const onMove = async (task: Task, status: TaskStatus) => {
    setMoveError(null);
    try {
      await setStatus(task.id, status, task.version);
      refresh();
    } catch (err) {
      if (err instanceof TaskApiError) {
        setMoveError(err.isFixable ? err.missing.join(" · ") : err.message);
      } else {
        setMoveError(err instanceof Error ? err.message : "Could not move the task");
      }
      refresh();
    }
  };

  const total = tasksQuery.data?.total ?? 0;
  const shown = tasksQuery.data?.tasks.length ?? 0;
  const hasMore = shown < total;

  const canCreate = Boolean(meta && meta.my_role !== "employee");

  /* Whether anything is actually narrowing the result set. Sort and paging are
     excluded: they change the order and the window, never the population, so an
     empty board under a sort is still an empty board. */
  const isFiltered = Boolean(
    filters.status?.length ||
      filters.priority?.length ||
      filters.assignee_id ||
      filters.department_id ||
      filters.tag_process ||
      filters.tag_store ||
      filters.tag_channel ||
      filters.tag_system ||
      filters.tag_role ||
      filters.sync_status ||
      filters.overdue ||
      filters.q?.trim() ||
      searchInput.trim(),
  );

  const showEmptyState = !tasksQuery.isLoading && total === 0;

  const openCreate = () => {
    setCreateOpen(true);
  };

  const clearFilters = () => {
    setSearchInput("");
    setFilters({ ...DEFAULTS, sort: filters.sort, direction: filters.direction });
  };

  const initialLoading = (!meta && metaQuery.isLoading) || (!tasksQuery.data && tasksQuery.isLoading);
  const renderContent = () => {
    if ((!meta && metaQuery.isLoading) || (!tasksQuery.data && tasksQuery.isLoading)) return null;
    if (!meta || !tasksQuery.data) return <PageLoadError name="Task Tracker" message={metaQuery.error?.message || tasksQuery.error?.message} onRetry={refresh} />;
  
    return (
      <div className="h-full flex flex-col bg-dark-bg text-dark-text overflow-hidden">
        {/* ── Toolbar ───────────────────────────────────────────── */}
        <TaskFilterToolbar
          meta={meta}
          filters={{ ...filters, q: searchInput || undefined }}
          onChange={onFiltersChange}
          total={total}
          loading={tasksQuery.isLoading}
          onRefresh={refresh}
        />
  
        {/* ── View toggle + move errors ─────────────────────────── */}
        <div className="px-3 py-1.5 border-b border-dark-border flex items-center gap-1.5">
          {canCreate && (
            <button
              onClick={() => openCreate()}
              className={`${TOGGLE} border-dark-accent bg-dark-accent text-white hover:opacity-90`}
            >
              <Plus className="w-3 h-3" />
              New task
            </button>
          )}
  
          <div className="flex items-center gap-0.5 bg-dark-bg3 border border-dark-border rounded p-0.5">
            <button
              onClick={() => setView("table")}
              disabled={view === "table"}
              className={`${TOGGLE} ${
                view === "table" ? "bg-dark-accent text-white border-dark-accent" : "border-transparent text-dark-text3 hover:text-dark-text"
              }`}
            >
              <List className="w-3 h-3" />
              Table
            </button>
            <button
              onClick={() => setView("kanban")}
              disabled={view === "kanban"}
              className={`${TOGGLE} ${
                view === "kanban" ? "bg-dark-accent text-white border-dark-accent" : "border-transparent text-dark-text3 hover:text-dark-text"
              }`}
            >
              <Kanban className="w-3 h-3" />
              Kanban
            </button>
          </div>
  
          {isManager && (
            <button
              onClick={() => exceptionsQuery.refetch()}
              className={`${TOGGLE} ${
                exceptionsQuery.isLoading ? "opacity-60" : ""
              } border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20`}
              title="Reload §14/§15 exception queues & workload"
            >
              <ShieldAlert className="w-3 h-3" />
              Exceptions
            </button>
          )}
  
          {moveError && (
            <span className="text-[10px] text-red-300 flex items-center gap-1 min-w-0">
              {moveError}
            </span>
          )}
  
          <div className="flex-1" />
          {setStatusError && (
            <span className="text-[10px] text-red-300">{setStatusError.message}</span>
          )}
        </div>
  
        {/* ── Management exception panel (§14/§15) ──────────────── */}
        {isManager && meta && (
          <ManagementExceptionPanel
            data={exceptionsQuery.data}
            loading={exceptionsQuery.isLoading}
            error={exceptionsQuery.error?.message}
            onOpenTask={(id) => setSelectedId(id)}
            onRefresh={() => {
              exceptionsQuery.refetch();
              workloadQuery.refetch();
            }}
            workloadSource={workloadQuery.data?.source ?? null}
            workloadComputedAt={workloadQuery.data?.computed_at ?? null}
          />
        )}
  
        {/* ── Board, or the reason there is nothing on it ────────── */}
        {showEmptyState ? (
          <TaskTrackerEmptyState
            filtered={isFiltered}
            canCreate={canCreate}
            onClearFilters={clearFilters}
            onCreate={openCreate}
          />
        ) : view === "table" ? (
          <TaskTableView
            tasks={tasksQuery.data?.tasks || []}
            loading={tasksQuery.isLoading}
            sort={filters.sort || "updated_at"}
            direction={filters.direction || "desc"}
            onSort={(key) =>
              setFilters((current) => ({
                ...current,
                sort: key,
                direction: current.direction === "asc" ? "desc" : "asc",
              }))
            }
            onOpen={openTask}
          />
        ) : (
          <TaskKanbanView
            tasks={tasksQuery.data?.tasks || []}
            onOpen={openTask}
            onMove={onMove}
            canEditChecklist={canCreate}
            onChanged={refresh}
          />
        )}
  
        {/* ── Paging ────────────────────────────────────────────── */}
        {total > 0 && (
          <div className="border-t border-dark-border px-3 py-2 flex items-center justify-center gap-3">
            <span className="text-[10px] text-dark-text3 tabular-nums">
              Showing {shown} of {total}
            </span>
            {hasMore && (
              <button
                onClick={() => setPages((current) => current + 1)}
                disabled={tasksQuery.isLoading}
                className={`${TOGGLE} border-dark-border bg-dark-bg3 text-dark-text2 hover:text-dark-text`}
              >
                <ChevronDown className={`w-3 h-3 ${tasksQuery.isLoading ? "animate-pulse" : ""}`} />
                {tasksQuery.isLoading
                  ? "Loading…"
                  : `Load ${Math.min(PAGE_SIZE, total - shown)} more`}
              </button>
            )}
          </div>
        )}
  
        {/* ── Detail modal, loading the same backend the board read ── */}
        {selectedId != null && meta && (
          <TaskDetailsModal
            taskId={selectedId}
            meta={meta}
            users={meta.assignees}
            onClose={() => setSelectedId(null)}
            onChanged={refresh}
          />
        )}
  
        {/* ── Create task (§12 checklist) ─────────── */}
        {createOpen && (
          <CreateTaskModal
            meta={meta ?? emptyMeta}
            onClose={() => setCreateOpen(false)}
            onCreated={(taskId) => {
              setCreateOpen(false);
              refresh();
              /* Open it straight away: whoever just created a task almost always
                 wants to check or start it, and this saves hunting for the row. */
              setSelectedId(taskId);
            }}
          />
        )}
      </div>
    );
  };

  return (
    <PageLoadingBoundary name="Task Tracker" skeletonKey="task_tracker:tasks" loading={initialLoading} error={!initialLoading && (!meta || !tasksQuery.data)}>
      {renderContent()}
    </PageLoadingBoundary>
  );
}
