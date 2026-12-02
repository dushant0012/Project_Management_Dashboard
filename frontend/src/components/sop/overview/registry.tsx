import { Activity, BookOpen, FileText, History, Lightbulb, Paperclip, Paperclip as Clip, Users, UserRound, Workflow, ListChecks } from "lucide-react";
import {
  ActivityBody, AssignedAssetsBody, DescriptionBody, EmployeeAssetsBody,
  HistoryBody, InsightBody, ResourcesAssignedBody, ResourcesEmployeeBody,
  SopStepsBody, SubtasksBody, TaskFactsBody, WorkflowBody,
} from "./bodies/SopBodies";
import type { SopFieldDef, SopFieldTab } from "./types";

/* ── The SOP component catalogue ───────────────────────────────────────────
 * Same contract as the W List and Designer registries: adding a component means
 * one object here plus one body function, and the Add Components menu, the
 * Overview board and the saved per-user layout all pick it up with no further
 * wiring.
 */
/* EVERY section of EVERY tab in the drawer, each one its own component. The
   split follows what is actually a separate section on screen, not what happens
   to be one function in the page — `renderAssetsSection` draws two cards, so it
   is two entries here. */
export const SOP_FIELDS: SopFieldDef[] = [
  { id: "asset.description",     label: "Description",      tab: "asset",     Icon: FileText,  Body: DescriptionBody },
  { id: "asset.details",         label: "Details",          tab: "asset",     Icon: UserRound, Body: TaskFactsBody },

  { id: "asset.subtasks",        label: "Subtasks",         tab: "asset",     Icon: ListChecks, wide: true, Body: SubtasksBody },
  { id: "asset.assignedAssets",  label: "Assign Assets",    tab: "asset",     Icon: Clip,      Body: AssignedAssetsBody },
  { id: "asset.employeeAssets",  label: "Employee Assets",  tab: "asset",     Icon: Users,     Body: EmployeeAssetsBody },
  { id: "sop.steps",             label: "SOP",              tab: "sop",       Icon: BookOpen,  wide: true, Body: SopStepsBody },
  { id: "workflow.board",        label: "Workflow",         tab: "workflow",  Icon: Workflow,  wide: true, Body: WorkflowBody },
  { id: "activity.list",         label: "Activity",         tab: "activity",  Icon: Activity,  wide: true, Body: ActivityBody },
  { id: "history.log",           label: "History",          tab: "history",   Icon: History,   wide: true, Body: HistoryBody },
  /* Two distinct components, not one. The old combined "Resources" entry
     rendered BOTH cards inside a single board card, so the pair could never be
     placed, sized or removed independently — which is exactly what made them
     read as one thing. */
  { id: "resources.assigned",    label: "Assign Assets",    tab: "resources", Icon: Clip,      wide: true, Body: ResourcesAssignedBody },
  { id: "resources.employee",    label: "Employee Assets",  tab: "resources", Icon: Users,     wide: true, Body: ResourcesEmployeeBody },
  { id: "insight.main",          label: "Insights & Metrics", tab: "insight", Icon: Lightbulb, wide: true, Body: InsightBody },
];

export const SOP_FIELD_BY_ID: Record<string, SopFieldDef> =
  Object.fromEntries(SOP_FIELDS.map(f => [f.id, f]));

export const SOP_TAB_LABEL: Record<SopFieldTab, string> = {
  asset: "Asset",
  sop: "SOP",
  workflow: "Workflow",
  activity: "Activity",
  history: "History",
  resources: "Resources",
  insight: "Insight",
};

export const SOP_TAB_ORDER: SopFieldTab[] = ["asset", "sop", "workflow", "activity", "history", "resources", "insight"];

export const sopFieldsForTab = (tab: SopFieldTab) => SOP_FIELDS.filter(f => f.tab === tab);
