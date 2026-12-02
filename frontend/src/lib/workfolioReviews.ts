import type { WorkfolioSourceFreshness } from "./workfolioCustomTemplate";

export type WorkfolioReviewStatus = "flagged" | "reviewed" | "explained" | "confirmed_issue" | "follow_up_completed";
export type WorkfolioReviewStatusFilter = WorkfolioReviewStatus | "all" | "open";

export type WorkfolioReviewSummary = {
  open_flags: number | null;
  employees_with_open_flags: number | null;
  enabled: boolean;
  open_by_employee: Record<string, number> | null;
  stale: boolean;
};

export interface WorkfolioReviewRules {
  enabled: boolean;
  daily_idle_minutes: number | null;
  unproductive_minutes: number | null;
  unproductive_percent: number | null;
  recurrence_days: number;
  updated_at?: string | null;
  updated_by?: string | null;
}

export interface WorkfolioReviewHistory {
  id: number;
  from_status: WorkfolioReviewStatus;
  to_status: WorkfolioReviewStatus;
  explanation: string;
  assignee_id: number | null;
  next_action: string;
  actor_id: number;
  actor_name: string;
  created_at: string;
}

export interface WorkfolioReviewFlag {
  flag_key: string;
  employee_name: string;
  employee_email: string;
  date: string;
  kind: "daily_idle" | "unproductive" | "recurring";
  trigger: string;
  evidence: {
    worked_minutes: number | null;
    idle_minutes: number | null;
    unproductive_minutes: number | null;
    unproductive_percent: number | null;
    occurrence_days: number;
    dates: string[];
    source: string;
  };
  rule_snapshot: WorkfolioReviewRules;
  active: boolean | null;
  status: WorkfolioReviewStatus;
  explanation: string;
  assignee_id: number | null;
  next_action: string;
  updated_at: string | null;
  updated_by: string | null;
  history: WorkfolioReviewHistory[];
}

export interface WorkfolioReviewResponse extends WorkfolioSourceFreshness {
  rules: WorkfolioReviewRules;
  flags: WorkfolioReviewFlag[];
  data_issues: string[];
  can_manage: boolean;
  owners: { id: number; name: string; email: string }[];
  start_date: string;
  end_date: string;
  source: string;
  limitation: string | null;
}

export interface WorkfolioReviewUpdate {
  status: WorkfolioReviewStatus;
  explanation: string;
  assignee_id: number | null;
  next_action: string;
  start_date: string;
  end_date: string;
  expected_updated_at: string | null;
}

export const WORKFOLIO_REVIEW_STATUS_LABELS: Record<WorkfolioReviewStatus, string> = {
  flagged: "Flagged",
  reviewed: "Reviewed",
  explained: "Explained",
  confirmed_issue: "Confirmed issue",
  follow_up_completed: "Follow-up completed",
};

export function isOpenWorkfolioReview(flag: Pick<WorkfolioReviewFlag, "status">): boolean {
  return flag.status !== "explained" && flag.status !== "follow_up_completed";
}

export function matchesWorkfolioReviewStatus(flag: Pick<WorkfolioReviewFlag, "status">, filter: WorkfolioReviewStatusFilter): boolean {
  return filter === "all" || (filter === "open" ? isOpenWorkfolioReview(flag) : flag.status === filter);
}

export function summarizeWorkfolioReviews(data: WorkfolioReviewResponse | null, stale = false): WorkfolioReviewSummary {
  const enabled = Boolean(data?.rules.enabled);
  const isStale = stale || data?.source === "unavailable" || Boolean(data?.source_stale);
  if (!data || (!(enabled && data.source !== "unavailable") && !data.flags.length)) {
    return { open_flags: null, employees_with_open_flags: null, enabled, open_by_employee: null, stale: isStale };
  }
  const open = data.flags.filter(isOpenWorkfolioReview);
  const byEmployee = new Map<string, number>();
  for (const flag of open) {
    const email = flag.employee_email.trim().toLowerCase();
    if (email) byEmployee.set(email, (byEmployee.get(email) || 0) + 1);
  }
  return {
    open_flags: open.length,
    employees_with_open_flags: byEmployee.size,
    enabled,
    open_by_employee: Object.fromEntries(byEmployee),
    stale: isStale,
  };
}

export function nextWorkfolioReviewStatuses(status: WorkfolioReviewStatus): WorkfolioReviewStatus[] {
  const next: Record<WorkfolioReviewStatus, WorkfolioReviewStatus[]> = {
    flagged: ["reviewed"], reviewed: ["explained", "confirmed_issue"],
    explained: ["follow_up_completed"], confirmed_issue: ["follow_up_completed"], follow_up_completed: [],
  };
  return [status, ...next[status]];
}

