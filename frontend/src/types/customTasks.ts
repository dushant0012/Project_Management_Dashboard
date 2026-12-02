import type { SubtaskOut } from "./workOrders";

export type TaskWorkflow = "hourly" | "custom" | "repeated" | "multi";
export const TASK_WORKFLOWS = [
  { key: "hourly" as const, label: "Hourly", description: "Track effort against expected hours" },
  { key: "custom" as const, label: "Custom", description: "Manage a task with your own scope" },
  { key: "repeated" as const, label: "Repeated", description: "Keep recurring work on schedule" },
  { key: "multi" as const, label: "Multi-output", description: "Track delivery against an output target" },
];
export interface CustomTask {
  id: number; task_id: number; display_id: string; title: string; description: string;
  workflow: TaskWorkflow; department_id: number; department_name: string;
  status: string; priority: string; deadline: string | null; created_at: string;
  created_by_name: string; assignees: { id: number; name: string }[];
  style: string | null; expected_hours: number; recurrence: string | null;
  output_target: number; output_done: number; subtasks: SubtaskOut[];
  sync_status: "pending" | "synced" | "failed"; department_synced: boolean; log_synced: boolean;
  permissions: Record<string, boolean>;
}
export interface CustomTaskList {
  items: CustomTask[]; total: number;
  summary: { total: number; in_progress: number; overdue: number; completed: number };
  workflow_counts: Record<TaskWorkflow, number>;
  assignees: { id: number; name: string }[];
}
export interface CustomTaskCreate {
  request_key: string; title: string; description: string; department_id: number;
  workflow: TaskWorkflow; assignee_id: number | null; assignee_name?: string; priority: string; status: string;
  deadline: string | null; expected_hours: number; recurrence: string | null;
  output_target: number; style: string; tag_store: string | null; tag_process: string | null;
  tag_system: string | null; checklist: { label: string; is_mandatory: boolean; requires_proof: boolean }[];
  image_links: string[]; video_links: string[]; reference_links: string[];
}

export interface CustomTaskUpdate {
  priority?: string;
  recurrence_rule?: string;
  assignee_name?: string;
  assignee_id?: number | null;
  status?: string;
  description?: string;
}
