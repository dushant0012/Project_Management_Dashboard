/**
 * Dashboards — every dashboard we have, in the AI master template, like any
 * other page: Sheet / Board / Audit, the same pop-up, and a finding on each one
 * that isn't on real data yet, so it can be turned into a task.
 * Data: backend/v2/sources/board.py.
 */
import { useEffect, useState } from "react";
import type { TreeRow } from "../types";
import type { MasterConfig } from "../templates/master/MasterTemplate";
import { useUpdateRowMutation } from "../api/v2Api";
import { GoldCheck, isOfficialTemplate } from "../ui/OfficialBadge";

/** What's wrong with a dashboard, in the cell: anything the data can't tell us. */
function IssueCell({ row }: { row: TreeRow }) {
  const [text, setText] = useState(String(row.fields.issue ?? ""));
  const [save] = useUpdateRowMutation();
  useEffect(() => setText(String(row.fields.issue ?? "")), [row.id, row.fields.issue]);
  return (
    <input
      value={text}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== String(row.fields.issue ?? "") && void save({ page: "board", row: row.id, changes: { issue: text } })}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      placeholder="Write what is wrong…"
      title="Anything the data can't tell us. Write it and this dashboard shows as needing work."
      className={`h-7 w-full min-w-[180px] rounded-md border bg-transparent px-2 text-[15px] outline-none focus:border-indigo-500 ${text ? "border-amber-500/50 text-amber-700 dark:text-amber-300" : "border-transparent text-dark-text2 hover:border-dark-border"}`}
    />
  );
}

const TEMPLATE_TONE: Record<string, string> = {
  "AI master template": "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  "AI audit template": "bg-teal-500/10 text-teal-700 dark:text-teal-300",
  "Task template": "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  "Own screen": "bg-slate-500/10 text-slate-600 dark:text-slate-300",
  "Not built": "bg-dark-bg3 text-dark-text3",
};
const STATE_TONE: Record<string, string> = {
  live: "bg-emerald-500", sample: "bg-violet-500", empty: "bg-amber-500",
  warning: "bg-amber-500",
  error: "bg-red-500", blocked: "bg-red-500", not_built: "bg-slate-400",
  tool: "bg-slate-400", reading: "bg-sky-400",
};

const pill = (text: string, tone: string) => <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[13px] font-semibold ${tone}`}>{text}</span>;

export const dashboards: MasterConfig = {
  key: "board",
  bot: "dashboard-bot",
  title: "Dashboards",
  description: "Every dashboard we have: which template it uses, what data it really holds, and what is left to do on it.",
  nameLabel: "Dashboard",
  searchPlaceholder: "Search dashboards…",
  noun: ["dashboard", "dashboards"],
  // The dashboard team's own area: the list is the audit, and everything to do is in Tasks.
  sections: ["audit", "plan", "tasks", "skills", "connections"],
  sectionLabels: { audit: "All dashboards" },
  pageSize: 100,
  checks: [],
  isIdle: (r) => ["reading", "tool"].includes(String(r.fields.state)) || Boolean(r.fields.done),
  idleLabel: "Not assessed",
  banner: () => <p className="text-sm text-dark-text2">Health reflects tracked data issues, not a full feature test. Pending checks and pages without their own data are not assessed. Approve fixes creates tasks; it does not confirm a repair.</p>,
  stats: [
    { label: "Dashboards", key: "dashboards", type: "number" },
    { label: "On real data", key: "live", type: "number" },
    { label: "Need work", key: "needs_work", type: "number" },
    { label: "Not built", key: "not_built", type: "number" },
  ],
  initialSort: { id: "state", desc: false },
  // Our own list, so only the columns that say something about a dashboard.
  hiddenColumns: ["_star", "_review", "_owner", "_fix", "note", "done"],
  rowLink: (r: TreeRow) => (r.fields.page ? `/v2/${r.fields.page}` : undefined),
  doneField: { key: "done", label: "Done" },
  // Tasks beside All dashboards are about the dashboards in general; a dashboard's own work opens in its pop-up.
  pageTasksOnly: true,
  renderers: {
    template: (r: TreeRow) => {
      const name = String(r.fields.template || "Not built");
      return <span className="inline-flex items-center gap-1.5">{isOfficialTemplate(name) && <GoldCheck />}{pill(name, TEMPLATE_TONE[name] ?? TEMPLATE_TONE["Not built"])}</span>;
    },
    issue: (r: TreeRow) => <IssueCell row={r} />,
    state: (r: TreeRow) => (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={String(r.fields.why || "")}>
        <span className={`h-2 w-2 rounded-full ${STATE_TONE[String(r.fields.state)] ?? "bg-slate-400"}`} />
        {String(r.fields.state_label || r.fields.state || "")}
      </span>
    ),
  },
  popup: {
    kindOf: () => "Dashboard",
    highlight: ["records"],
    badgeFields: ["template", "state_label"],
    tabs: [],
  },
};
