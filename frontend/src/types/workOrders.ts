// -- Department & User Types ----------------------------------------
export interface DepartmentOut {
  id: number;
  name: string;
  description: string | null;
  created_at: string;
  member_count: number;
}

export interface Department extends DepartmentOut {}

export interface AdminUserOut {
  id: number;
  username: string;
  email: string;
  role: string;
  department_id: number | null;
  department_name: string | null;
  is_active: boolean;
  created_at: string;
}

export interface AdminUser extends AdminUserOut {}

// -- Auth Types -----------------------------------------------------
export interface LoginResponse {
  access_token: string;
  token_type: string;
  user: {
    id: number;
    email: string;
    name: string;
    role: string;
  };

  department_id?: number;
  department_name?: string;
}

export interface ChangePasswordPayload {
  current_password: string;
  new_password: string;
}

// -- Work Order Types -----------------------------------------------

export interface WorkOrderCreatePayload {
    title: string;
    description?: string;
    assignees: number[];
    custom_assignees?: string[];
    priority?: string;
    deadline?: string;
    status?: string;
    recurrence_rule?: string;
    imported_from?: string;
    department_id?: number | null;
    assigned_styles?: string[];
    time_spent_minutes?: number;
    pending_reason?: string;
    started_at?: string | null;
    amount_target?: number;
    amount_done?: number;
    amount_unit?: string | null;
    progress_percent?: number | null;
}

export interface WorkOrderUpdatePayload {
    title?: string;
    description?: string;
    assignees?: number[];
    priority?: string;
    status?: string;
    deadline?: string | null;
    recurrence_rule?: string;
    imported_from?: string;
    department_id?: number | null;
    time_spent_minutes?: number;
    pending_reason?: string;
    started_at?: string | null;
    actual_time_minutes?: number;
    amount_target?: number;
    amount_done?: number;
    amount_unit?: string | null;
    progress_percent?: number | null;
}

export interface WorkOrderOut {
  permissions?: Record<string, boolean> | null;
    id: number;
    sqlid?: number;
    title: string;
    description?: string;
    assignees: { id: number; name: string }[];
    custom_assignees?: string[];
    created_by: number;
    created_by_name: string;
    priority: string;
    status: string;
    deadline: string | null;
    created_at: string;
    updated_at: string;
    attachment_count: number;
    assigned_asset_count: number;
    employee_asset_count: number;
    display_id: string;
    is_archived: boolean;
    subtask_total: number;
    subtask_completed: number;
    recurrence_rule: string | null;
    department_id: number | null;
    imported_from: string | null;
    time_spent_minutes: number;
    pending_reason: string | null;
    started_at?: string | null;
    completed_at?: string | null;
    actual_time_minutes?: number;
    amount_target?: number;
    amount_done?: number;
    amount_unit?: string | null;
    progress_percent?: number | null;
    sop_id?: number | null;
    sop_version_id?: number | null;
    sop_run_id?: number | null;
}
// -- Subtask Types --------------------------------------------------
export interface SubtaskCreate {
  title: string;
  assigned_to?: number | null;
  deadline?: string | null;
  start_date?: string | null;
  priority?: string;
  status?: string;
  time_spent_minutes?: number;
  pending_reason?: string;
  started_at?: string | null;
  amount_target?: number;
  amount_done?: number;
  amount_unit?: string | null;
  progress_percent?: number | null;
}

export interface SubtaskUpdate {
  title?: string;
  is_completed?: boolean;
  assigned_to?: number | null;
  deadline?: string | null;
  start_date?: string | null;
  priority?: string;
  status?: string;
  time_spent_minutes?: number;
  pending_reason?: string;
  started_at?: string | null;
  actual_time_minutes?: number;
  amount_target?: number;
  amount_done?: number;
  amount_unit?: string | null;
  progress_percent?: number | null;
}

export interface SubtaskOut {
  id: number;
  work_order_id: number;
  title: string;
  is_completed: boolean;
  is_required?: boolean;
  assigned_to: number | null;
  assignee_name: string | null;
  deadline: string | null;
  start_date: string | null;
  priority: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  time_spent_minutes: number;
  pending_reason: string | null;
  started_at?: string | null;
  actual_time_minutes?: number;
  amount_target?: number;
  amount_done?: number;
  amount_unit?: string | null;
  progress_percent?: number | null;
}

// -- Performance Types ----------------------------------------------
export interface UserPerformanceOut {
    user_id: number
    user_name: string
    employee_email?: string
    department_name: string | null
    tasks_assigned: number
    tasks_completed: number
    tasks_in_progress: number
    tasks_overdue: number
    tasks_overdue_total: number
    avg_completion_days: number
    completion_rate: number
    comments_posted: number
    activity_score: number
    subtasks_created: number
}

export interface TeamAiReviewResponse {
  period_days: number;
  generated_at: string;
  team_summary: {
    total_assigned: number;
    total_completed: number;
    total_overdue: number;
    avg_score: number;
    avg_completion_rate: number;
    employee_count: number;
  };
  team_review: string;
  employees: Array<{
    user_id: number;
    user_name: string;
    department_name: string | null;
    performance_data: UserPerformanceOut;
    ai_review: string;
    generated_at: string;
  }>;
  is_stale?: boolean;
  cached?: boolean;
}

export interface SendReportRequest {
  user_id: number;
  days: number;
  review_text: string;
  employee_email: string;
  employee_name: string;
}

export interface AIPerformanceReview {
  user_id: number;
  user_name: string;
  period_days: number;
  performance_data: UserPerformanceOut;
  ai_review: string;
  generated_at: string;
}

// -- Import Types ---------------------------------------------------
export interface ImportResult {
  total_rows: number;
  imported: number;
  skipped: number;
  errors: string[];
}

export interface AttachmentOut {
    id: number;
    work_order_id: number;
    filename: string;
    file_path: string;
    file_size?: number;
    uploaded_at: string;
    uploaded_by?: number;
    uploaded_by_name: string;
    category?: "assigned" | "employee";
}

export interface ActivityOut {
    id: number;
    work_order_id: number;
    action: string;
    old_value?: string;
    new_value?: string;
    note?: string;
    timestamp: string;
    user_name: string;
}

export interface CommentOut {
  id: number;
  work_order_id: number;
  user_id: number;
  user_name: string;
  message: string;
  created_at: string;
}

export interface NotificationOut {
  id: number;
  work_order_id: number | null;
  work_order_title: string | null;
  work_order_display_id: string | null;
  type: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

export interface TaskHistoryItem {
  id: number;
  display_id: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
  deadline: string | null;
  days_taken: number | null;
}




