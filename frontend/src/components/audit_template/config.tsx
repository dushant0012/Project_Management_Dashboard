import { Activity, Calculator, CircleAlert, CircleCheck, Clock, Globe, ListChecks, MapPin, Megaphone, OctagonAlert, Package, Scale, Tag, TriangleAlert, Truck } from "lucide-react";
import { type BlockCatalog, type BlockDef } from "../task_management/popup/blocks";
import { Status } from "./types";
import { ProductTabIcon } from "../products/ProductPopupHeader";

export const AUDIT_KEY = "merchant_center";
export const VIEW_KEY = "tdo.audit.view.v1";
export const PRIORITIES = ["Critical", "High", "Medium", "Low"] as const;
// Template E's audit priority colours (AUDIT_PRI).
export const PRIORITY_COLOR: Record<string, string> = { Critical: "#E2445C", High: "#FDAB3D", Medium: "#579BFC", Low: "#A0A3B1" };
export const TASK_PRIORITY: Record<string, string> = { Critical: "Urgent", High: "High", Medium: "Medium", Low: "Low" };

// Template E's audit statuses (ASTAT).
export const STATUSES = [
  { key: "error", label: "Error", kpi: "Errors", color: "#E5484D", Icon: CircleAlert },
  { key: "warning", label: "Warning", kpi: "Warnings", color: "#F5A524", Icon: TriangleAlert },
  { key: "passed", label: "Passed", kpi: "Passed", color: "#17A34A", Icon: CircleCheck },
  { key: "open", label: "Not checked", kpi: "Not checked", color: "#8A93A3", Icon: Clock },
] as const;
export const STATUS_KEYS = STATUSES.map((s) => s.key) as Status[];
export const STATUS = Object.fromEntries(STATUSES.map((s) => [s.key, s])) as Record<Status, (typeof STATUSES)[number]>;

// Template E's six audit categories (GROUPS); every subcategory of the sheet belongs to one (AGROUP).
export const GROUPS = [
  { key: "acct", label: "Account & Website", color: "#3B82F6", Icon: Globe },
  { key: "feed", label: "Products & Feed", color: "#8B5CF6", Icon: Package },
  { key: "policy", label: "Policy & Returns", color: "#0EA5E9", Icon: Scale },
  { key: "ship", label: "Shipping & Coverage", color: "#F59E0B", Icon: Truck },
  { key: "ads", label: "Ads & Promotions", color: "#10B981", Icon: Megaphone },
  { key: "mon", label: "Monitoring", color: "#64748B", Icon: Activity },
] as const;
export type GroupKey = (typeof GROUPS)[number]["key"];
export const GROUP = Object.fromEntries(GROUPS.map((g) => [g.key, g])) as Record<GroupKey, (typeof GROUPS)[number]>;
export const GROUP_OF: Record<string, GroupKey> = {
  "Account Status": "acct", "Website": "acct", "Business Information": "acct",
  "Product Approval": "feed", "Data Sources": "feed", "Product Count": "feed", "Automatic Products": "feed", "Diagnostics": "feed",
  "Policy": "policy", "Returns": "policy",
  "Shipping": "ship", "Country Coverage": "ship", "Country Approval": "ship", "Destinations": "ship",
  "Google Ads": "ads", "Google Ads Link": "ads", "Promotions": "ads", "Monitoring": "mon",
};
/* The pop-up's block library. Sir (Loom 3): "just Tags and Subtasks for now", so the
   standard tabs are Overview · Subtasks · Tags · Activity; template E's four audit
   tabs are offered under "+ Add block" for whoever wants them as their own tabs. */
export type AuditBlock = "overview" | "subtasks" | "tags" | "activity" | "check" | "where" | "count" | "pass";
export const AUDIT_BLOCKS: Record<AuditBlock, BlockDef> = {
  overview: { label: "Overview", icon: <ProductTabIcon label="Overview" />, desc: "Status, owner, dates and the check's details", standard: true },
  subtasks: { label: "Subtasks", icon: <ListChecks size={15} />, desc: "Break the check into small steps", standard: true },
  tags: { label: "Tags", icon: <Tag size={15} />, desc: "Labels to group and find checks", standard: true },
  activity: { label: "Activity", icon: <Activity size={15} />, desc: "Every change to this check", standard: true },
  check: { label: "Error details", icon: <OctagonAlert size={15} />, desc: "Error / what to check", standard: false },
  where: { label: "Where to look", icon: <MapPin size={15} />, desc: "Tool path and its steps", standard: false },
  count: { label: "What to count", icon: <Calculator size={15} />, desc: "What it means / what to count", standard: false },
  pass: { label: "Pass criteria", icon: <CircleCheck size={15} />, desc: "When this check passes", standard: false },
};
export const AUDIT_CATALOG: BlockCatalog<AuditBlock> = {
  blocks: AUDIT_BLOCKS, standard: ["overview", "subtasks", "tags", "activity"], storageKey: "tdo.audit.popup.layout.v1", noun: "check", audit: {},
};
export const DETAIL_FIELD: Partial<Record<AuditBlock, string>> = { check: "check", where: "tool", count: "meaning", pass: "pass_criteria" };

// Same columns, same order as the Google Sheet tab (ID … Priority). Status, owner and dates live in the pop-up and other views.
export const SHEET_COLUMNS = ["ID", "Main Category", "Subcategory", "Error / What to Check", "Exact Tool & Where to Look", "What It Means / What to Count", "Pass Criteria", "Priority"];
export const LONG_COLUMNS = new Set(["Error / What to Check", "Exact Tool & Where to Look", "What It Means / What to Count", "Pass Criteria"]);
