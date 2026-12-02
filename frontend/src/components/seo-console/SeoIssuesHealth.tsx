/*
 * SEO › Issues in the shared health layout (HealthHub), a child of the Audit Template like the other audit-style pages.
 * The severity of an issue (Error / Warning) is the board's column; a card opens the same issue drill-down the table row did.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

export interface SeoIssue { report: string; view: string; issue: string; severity: "error" | "warning"; items: number; key: string }

const SEVERITIES: { key: SeoIssue["severity"]; title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }[] = [
  { key: "error", title: "Error", hint: "Stops pages from being indexed or shown", ok: "No errors", tone: "bad", color: "#d93025", level: "RED" },
  { key: "warning", title: "Warning", hint: "Valid, but can be improved", ok: "No warnings", tone: "warn", color: "#e37400", level: "YELLOW" },
];
const n = (value: number) => Number(value || 0).toLocaleString("en-US");

function toHubModel(rows: SeoIssue[], onOpen: (row: SeoIssue) => void): HubModel {
  const columns: HubColumn[] = SEVERITIES.map(s => ({ key: `severity:${s.key}`, title: s.title, hint: s.hint, ok: s.ok, tone: s.tone, color: s.color }));
  const items = rows.map((row): HubItem => {
    const sev = SEVERITIES.find(s => s.key === row.severity) ?? SEVERITIES[1];
    const field = (label: string, value: string) => ({ label, value: value || "—", note: null, url: null });
    return {
      id: `seoi:${row.report}:${row.issue}`, level: sev.level, column: `severity:${sev.key}`, title: row.issue, tag: sev.title, age: "",
      what: `${n(row.items)} affected · ${row.report}`, tags: [{ text: row.report, tone: "info" }],
      openProduct: () => onOpen(row),
      detail: { title: row.issue, subtitle: row.report, status: null, more: 0, note: null, table: null, link: null,
        fields: [field("Severity", sev.title), field("Report", row.report), field("Affected", n(row.items))] },
    };
  });
  const per = (key: string) => rows.filter(row => row.severity === key).length;
  return {
    overall: per("error") ? "RED" : per("warning") ? "YELLOW" : "OK", glanceTitle: "Issues by severity",
    headline: `${rows.length} ${rows.length === 1 ? "issue" : "issues"}`,
    summary: `${n(rows.filter(r => r.severity === "error").reduce((a, r) => a + r.items, 0))} items with errors`,
    nums: SEVERITIES.map(s => ({ value: String(per(s.key)), label: s.title, color: s.color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function SeoIssuesHealth({ rows, search, toolbar, onOpen, fetchedAt }: {
  rows: SeoIssue[]; search: { value: string; onChange: (value: string) => void; placeholder: string }; toolbar?: ReactNode;
  onOpen: (row: SeoIssue) => void; fetchedAt: string | Date | null;
}) {
  const { subtasks, apply } = useHubExtras("seo-issues");
  const model = useMemo(() => apply(toHubModel(rows, onOpen)), [rows, onOpen, apply]);
  if (!model) return null;
  return <HealthHub kind="seo-issues" title="SEO Issues" model={model} fetchedAt={fetchedAt} tagLabel="Report"
    refreshing={false} onRefresh={() => {}} embedded controlsInBand hideTitle hideRefresh externalSearch={search} toolbarExtra={toolbar} hideBuiltinFilters subtasks={subtasks} />;
}
