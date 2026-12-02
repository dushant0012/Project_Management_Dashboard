/**
 * Task Tracker API client.
 *
 * Deliberately not routed through `lib/api.ts`: that helper collapses an error
 * body into `new Error(detail)`, and this module's 422 responses carry a
 * structured `{ error, missing[] }` payload that the UI renders as a checklist
 * of what is still outstanding. Stringifying it would turn a useful list into
 * "[object Object]".
 */

const BASE = "/api/v1/tasks";

export type TaskStatus =
  | "Not Started"
  | "Work in Progress"
  | "Blocked"
  | "Needs Approval"
  | "Complete"
  | "Approved"
  | "Error";

export type TaskPriority = "Low" | "Medium" | "High" | "Urgent";
export type SyncStatus = "Synced" | "Syncing" | "Sync Failed" | "Data Validation Failed";
export type EvidenceKind = "screenshot" | "video" | "document" | "sheet" | "shopify" | "other";
export type EvidenceContext = "blocked" | "completion" | "general";

export const STATUS_ORDER: TaskStatus[] = [
  "Not Started",
  "Work in Progress",
  "Blocked",
  "Needs Approval",
  "Complete",
  "Approved",
  "Error",
];

export interface Task {
  id: number;
  display_id: string;
  title: string;
  description: string | null;
  template_id: number | null;
  sop_id: string | null;
  sop_version: string | null;
  sop_run_id: number | null;
  assignee_id: number | null;
  assignee_name: string | null;
  created_by: number;
  created_by_name: string | null;
  escalation_owner_id: number | null;
  escalation_owner_name: string | null;
  department_id: number | null;
  department_name: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  started_at: string | null;
  submitted_at: string | null;
  completed_at: string | null;
  approved_at: string | null;
  approved_by: number | null;
  tag_process: string | null;
  tag_store: string | null;
  tag_channel: string | null;
  tag_system: string | null;
  tag_role: string | null;
  source_system: string | null;
  source_record_id: string | null;
  last_sync_time: string | null;
  sync_status: SyncStatus;
  validation_status: string;
  validation_message: string | null;
  employee_notes: string | null;
  manager_notes?: string | null;
  version: number;
  is_archived: number;
  created_at: string;
  updated_at: string | null;
  /* Added by the list endpoint */
  is_overdue?: boolean;
  days_overdue?: number;
  allowed_transitions?: TaskStatus[];
  open_blocker?: string | null;
  /* Board-card counters, aggregated server-side for the whole page */
  checklist_total?: number;
  checklist_done?: number;
  checklist_mandatory_open?: number;
  evidence_count?: number;
}

export interface ChecklistItem {
  id: number;
  task_id: number;
  label: string;
  is_mandatory: number;
  requires_proof: number;
  is_completed: number;
  completed_by: number | null;
  completed_at: string | null;
  evidence_id: number | null;
  sort_order: number;
}

export interface Evidence {
  id: number;
  task_id: number;
  context: EvidenceContext;
  kind: EvidenceKind;
  file_path: string | null;
  external_url: string | null;
  filename: string | null;
  mime_type: string | null;
  file_size: number | null;
  caption: string | null;
  uploaded_by: number;
  uploaded_by_name: string | null;
  uploaded_at: string;
}

export interface Escalation {
  id: number;
  task_id: number;
  blocked_by: number;
  blocked_by_name: string | null;
  blocked_at: string;
  blocked_reason: string;
  detailed_description: string;
  escalation_owner_id: number | null;
  escalation_owner_name: string | null;
  escalated_at: string | null;
  resolution_status: "Open" | "Resolved" | "Cancelled";
  resolved_at: string | null;
  resolved_by: number | null;
  resolved_by_name: string | null;
  resolution_notes: string | null;
}

export interface ActivityEntry {
  id: number;
  task_id: number;
  user_id: number | null;
  user_name: string | null;
  user_role: string | null;
  action: string;
  old_value: string | null;
  new_value: string | null;
  reason: string | null;
  ip_address: string | null;
  created_at: string;
}

export interface TaskDetail {
  task: Task;
  sections: string[];
  version: number;
  allowed_transitions: TaskStatus[];
  can_delegate: boolean;
  checklist?: ChecklistItem[];
  evidence?: Evidence[];
  escalations?: Escalation[];
  history?: ActivityEntry[];
  readiness: { ready: boolean; blockers: string[] };
}

export interface TaskListResponse {
  total: number;
  limit: number;
  offset: number;
  role: "employee" | "manager" | "admin";
  tasks: Task[];
}

export interface DirectoryUser {
  id: number;
  name: string;
  email: string | null;
  role: string;
  department_id: number | null;
  is_active: number;
}

export interface FilterMeta {
  statuses: TaskStatus[];
  priorities: TaskPriority[];
  sync_statuses: SyncStatus[];
  evidence_kinds: EvidenceKind[];
  tags: { process: string[]; store: string[]; channel: string[]; system: string[]; role: string[] };
  departments: { id: number; name: string }[];
  templates: { id: number; name: string }[];
  assignees: DirectoryUser[];
  transition_matrix: { from: TaskStatus; to: TaskStatus; roles: string[] }[];
  thresholds: {
    overload_active: number;
    overload_overdue: number;
    stalled_after_days: number;
    escalation_ageing_days: number;
  };
  my_role: "employee" | "manager" | "admin";
  my_id: number;
}

export interface WorkloadRow {
  user_id: number;
  user_name: string;
  user_role: string;
  department_id: number | null;
  department_name: string | null;
  assigned_tasks: number;
  active_tasks: number;
  overdue_tasks: number;
  blocked_tasks: number;
  pending_approval: number;
  due_today: number;
  due_this_week: number;
  load_score: number;
  is_overloaded: boolean;
  assignee_inactive?: boolean;
}

export interface WorkloadResponse {
  source: "live" | "cache";
  computed_at: string;
  thresholds: FilterMeta["thresholds"];
  employees: WorkloadRow[];
}

export interface ExceptionTask extends Task {
  days_overdue?: number;
  days_blocked?: number;
  days_waiting?: number;
  days_idle?: number;
  is_ageing?: boolean;
  blocked_reason?: string;
  detailed_description?: string;
  blocked_at?: string;
  blocked_by_name?: string | null;
  escalation_id?: number;
}

export interface ExceptionsResponse {
  generated_at: string;
  department_id: number | null;
  thresholds: FilterMeta["thresholds"];
  summary: {
    overdue: number;
    blocked: number;
    awaiting_approval: number;
    stalled: number;
    failed: number;
    unassigned: number;
    overloaded_employees: number;
    ageing_blockers: number;
  };
  overdue: ExceptionTask[];
  blocked: ExceptionTask[];
  awaiting_approval: ExceptionTask[];
  stalled: ExceptionTask[];
  failed: ExceptionTask[];
  unassigned: ExceptionTask[];
  overloaded_employees: WorkloadRow[];
  orphaned_assignees: WorkloadRow[];
  workload: WorkloadRow[];
}

export interface TaskTemplateChecklistItem {
  id: number;
  template_id: number;
  label: string;
  is_mandatory: number;
  requires_proof: number;
  sort_order: number;
}

/**
 * A row from `task_templates` plus its checklist. The endpoint selects the whole
 * row, so the defaults the create form pre-fills from (`due_days_offset`,
 * `default_priority`, the tag columns) are all present.
 */
export interface TaskTemplate {
  id: number;
  name: string;
  description: string | null;
  department_id: number | null;
  department_name: string | null;
  default_status: TaskStatus;
  default_priority: TaskPriority;
  due_days_offset: number;
  requires_approval: number;
  requires_evidence: number;
  min_evidence_count: number;
  escalation_user_id: number | null;
  tag_process: string | null;
  tag_store: string | null;
  tag_channel: string | null;
  tag_system: string | null;
  tag_role: string | null;
  is_active: number;
  created_by: number | null;
  created_at: string;
  updated_at: string | null;
  checklist: TaskTemplateChecklistItem[];
}

export interface TaskFilters {
  status?: TaskStatus[];
  priority?: TaskPriority[];
  assignee_id?: number | null;
  department_id?: number | null;
  template_id?: number | null;
  tag_process?: string | null;
  tag_store?: string | null;
  tag_channel?: string | null;
  tag_system?: string | null;
  tag_role?: string | null;
  sync_status?: SyncStatus | null;
  overdue?: boolean | null;
  q?: string;
  sort?: string;
  direction?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

/* ── Errors ─────────────────────────────────────────────────────────────── */

/**
 * Carries the server's structured refusal so a component can branch on the
 * *kind* of failure rather than pattern-matching an English sentence.
 */
export class TaskApiError extends Error {
  status: number;
  code: string;
  missing: string[];
  allowed?: TaskStatus[];
  currentVersion?: number;

  constructor(status: number, detail: any) {
    const message =
      (typeof detail === "string" && detail) ||
      detail?.message ||
      detail?.missing?.[0] ||
      "Request failed";
    super(message);
    this.name = "TaskApiError";
    this.status = status;
    this.code = detail?.error || (status === 403 ? "forbidden" : "error");
    this.missing = Array.isArray(detail?.missing) ? detail.missing : [];
    this.allowed = detail?.allowed;
    this.currentVersion = detail?.current_version;
  }

  /** A refusal the user can act on by filling something in, vs. one they cannot. */
  get isFixable() {
    return this.missing.length > 0;
  }

  get isConflict() {
    return this.status === 409 && this.code === "version_conflict";
  }
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  /* Some callers (a widget gallery's live preview, say) hit a Task Tracker
     endpoint from a page that was never guaranteed Task Tracker access in
     the first place — a 401 there is a permissions mismatch, not proof the
     whole session expired, and should not log the user out of everything
     they were doing elsewhere in the app just for hovering a preview card. */
  { silent401 = false }: { silent401?: boolean } = {},
): Promise<T> {
  const token = localStorage.getItem("tdo_token");
  const isForm = init.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isForm ? {} : { "Content-Type": "application/json" }),
    ...((init.headers as Record<string, string>) || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${BASE}${path}`, { ...init, headers });

  if (res.status === 401) {
    if (!silent401 && !window.location.pathname.includes("/login")) {
      localStorage.removeItem("tdo_token");
      localStorage.removeItem("tdo_user");
      window.location.href = "/login";
    }
    throw new TaskApiError(401, { message: "Session expired" });
  }
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: res.statusText }));
    throw new TaskApiError(res.status, body?.detail ?? body);
  }
  return res.json();
}

function query(filters: TaskFilters): string {
  const params = new URLSearchParams();
  if (filters.status?.length) params.set("status", filters.status.join(","));
  if (filters.priority?.length) params.set("priority", filters.priority.join(","));
  const scalars: [string, unknown][] = [
    ["assignee_id", filters.assignee_id],
    ["department_id", filters.department_id],
    ["template_id", filters.template_id],
    ["tag_process", filters.tag_process],
    ["tag_store", filters.tag_store],
    ["tag_channel", filters.tag_channel],
    ["tag_system", filters.tag_system],
    ["tag_role", filters.tag_role],
    ["sync_status", filters.sync_status],
    ["overdue", filters.overdue],
    ["sort", filters.sort],
    ["direction", filters.direction],
    ["limit", filters.limit],
    ["offset", filters.offset],
  ];
  for (const [key, value] of scalars) {
    if (value !== null && value !== undefined && value !== "") params.set(key, String(value));
  }
  if (filters.q?.trim()) params.set("q", filters.q.trim());
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export const taskApi = {
  /* Also called from the panel widget gallery's live preview (QuickTaskBody
     in components/panel/widgets.tsx), which can render on any page — not
     only inside Task Tracker itself — just from hovering that one card, so
     a 401 here must not force a global logout. */
  meta: () => request<FilterMeta>("/meta/filters", {}, { silent401: true }),

  list: (filters: TaskFilters = {}) => request<TaskListResponse>(query(filters)),

  detail: (id: number) => request<TaskDetail>(`/${id}`),

  create: (body: Record<string, unknown>) =>
    request<Task>("", { method: "POST", body: JSON.stringify(body) }),

  patch: (id: number, body: Record<string, unknown>) =>
    request<Task>(`/${id}`, { method: "PATCH", body: JSON.stringify(body) }),

  setStatus: (id: number, status: TaskStatus, version: number, reason?: string) =>
    request<Task>(`/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status, version, reason }),
    }),

  block: (
    id: number,
    body: {
      blocked_reason: string;
      detailed_description: string;
      escalation_owner_id: number | null;
      evidence: { kind: EvidenceKind; url: string; caption?: string }[];
      version: number;
    },
  ) => request<Task>(`/${id}/block`, { method: "POST", body: JSON.stringify(body) }),

  unblock: (id: number, resolution_notes: string, version: number) =>
    request<Task>(`/${id}/unblock`, {
      method: "POST",
      body: JSON.stringify({ resolution_notes, version }),
    }),

  submitForApproval: (id: number, version: number, reason?: string) =>
    request<Task>(`/${id}/submit-approval`, {
      method: "POST",
      body: JSON.stringify({ version, reason }),
    }),

  approve: (id: number, version: number, reason?: string) =>
    request<Task>(`/${id}/approve`, { method: "POST", body: JSON.stringify({ version, reason }) }),

  addEvidenceLink: (
    id: number,
    body: { kind: EvidenceKind; url: string; caption?: string },
    context: EvidenceContext = "completion",
  ) =>
    request<Evidence>(`/${id}/evidence?context=${context}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  uploadEvidence: (
    id: number,
    file: File,
    kind: "screenshot" | "video" | "document" = "screenshot",
    context: EvidenceContext = "completion",
    caption?: string,
  ) => {
    const form = new FormData();
    form.append("file", file);
    const params = new URLSearchParams({ kind, context });
    if (caption) params.set("caption", caption);
    return request<Evidence>(`/${id}/evidence/upload?${params}`, { method: "POST", body: form });
  },

  deleteEvidence: (id: number, evidenceId: number) =>
    request<void>(`/${id}/evidence/${evidenceId}`, { method: "DELETE" }),

  addChecklistItem: (
    id: number,
    body: { label: string; is_mandatory?: boolean; requires_proof?: boolean },
  ) =>
    request<{ item: ChecklistItem; readiness: { ready: boolean; blockers: string[] } }>(
      `/${id}/checklist`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  deleteChecklistItem: (id: number, itemId: number) =>
    request<{ checklist: ChecklistItem[]; readiness: { ready: boolean; blockers: string[] } }>(
      `/${id}/checklist/${itemId}`,
      { method: "DELETE" },
    ),

  toggleChecklist: (id: number, itemId: number, is_completed: boolean, evidence_id?: number | null) =>
    request<{ checklist: ChecklistItem[]; readiness: { ready: boolean; blockers: string[] } }>(
      `/${id}/checklist/${itemId}`,
      { method: "PATCH", body: JSON.stringify({ is_completed, evidence_id: evidence_id ?? null }) },
    ),

  assign: (
    id: number,
    body: { assignee_id?: number; escalation_owner_id?: number; reason?: string; version: number },
  ) => request<Task>(`/${id}/assign`, { method: "POST", body: JSON.stringify(body) }),

  history: (id: number) => request<ActivityEntry[]>(`/${id}/history`),

  exceptions: (departmentId?: number | null) =>
    request<ExceptionsResponse>(
      `/management/exceptions${departmentId ? `?department_id=${departmentId}` : ""}`,
    ),

  workload: (departmentId?: number | null) =>
    request<WorkloadResponse>(
      `/workload/metrics${departmentId ? `?department_id=${departmentId}` : ""}`,
    ),

  myWorkload: () => request<WorkloadRow>("/workload/me"),

  templates: () => request<TaskTemplate[]>("/templates"),

  exportCsvUrl: () => `${BASE}/export/csv`,
};

/* ── Presentation helpers, shared by every view ─────────────────────────── */

export const STATUS_STYLE: Record<TaskStatus, string> = {
  "Not Started": "border-dark-border bg-dark-bg3 text-dark-text3",
  "Work in Progress": "border-blue-500/30 bg-blue-500/10 text-blue-300",
  Blocked: "border-red-500/30 bg-red-500/10 text-red-300",
  "Needs Approval": "border-amber-500/30 bg-amber-500/10 text-amber-300",
  Complete: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  Approved: "border-emerald-600 bg-emerald-600 text-white",
  Error: "border-rose-600 bg-rose-600/20 text-rose-300",
};

export const PRIORITY_STYLE: Record<TaskPriority, string> = {
  Urgent: "border-red-600 bg-red-600 text-white",
  High: "border-red-500/30 bg-red-500/10 text-red-300",
  Medium: "border-amber-500/25 bg-amber-500/10 text-amber-300",
  Low: "border-blue-500/25 bg-blue-500/10 text-blue-300",
};

export const SYNC_STYLE: Record<SyncStatus, string> = {
  Synced: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  Syncing: "border-blue-500/30 bg-blue-500/10 text-blue-300",
  "Sync Failed": "border-red-500/30 bg-red-500/10 text-red-300",
  "Data Validation Failed": "border-rose-500/30 bg-rose-500/10 text-rose-300",
};

export const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  screenshot: "Screenshot",
  video: "Video link",
  document: "Document",
  sheet: "Google Sheet",
  shopify: "Shopify admin",
  other: "Other link",
};

/** Which proof kinds are files vs links — drives the block/evidence forms. */
export const UPLOADABLE_KINDS: EvidenceKind[] = ["screenshot", "video", "document"];

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value.length <= 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Human phrasing for the activity log, so history reads as sentences. */
export function describeAction(entry: ActivityEntry): string {
  const who = entry.user_name || "Someone";
  switch (entry.action) {
    case "created":
      return `${who} created this task`;
    case "status_change":
      return `${who} moved it from ${entry.old_value} to ${entry.new_value}`;
    case "blocked":
      return `${who} reported a blocker`;
    case "unblocked":
      return `${who} resolved the blocker`;
    case "approved":
      return `${who} approved this task`;
    case "reassigned":
      return `${who} reassigned this task`;
    case "escalation_owner_changed":
      return `${who} changed the escalation owner`;
    case "evidence_added":
      return `${who} attached proof`;
    case "evidence_uploaded":
      return `${who} uploaded ${entry.new_value}`;
    case "evidence_removed":
      return `${who} removed proof`;
    case "checklist_checked":
      return `${who} ticked "${entry.old_value}"`;
    case "checklist_unchecked":
      return `${who} un-ticked "${entry.old_value}"`;
    default:
      if (entry.action.startsWith("edit.")) {
        return `${who} changed ${entry.action.slice(5).replace(/_/g, " ")}`;
      }
      return `${who} — ${entry.action}`;
  }
}
