/*
 * SEO › Enhancements and Shopping (rich results) in the shared health layout (HealthHub), a child of the Audit Template.
 * Columns: Invalid / Warning / Valid. Without an issue picked, the cards are the issues of the report (Invalid, Warning) and
 * its valid example URLs; a card opens that issue's drill-down. With an issue picked the cards are its example URLs.
 */
import { useMemo, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

export interface SeoEnhancementIssue { message: string; severity: string; items: number }
export interface SeoExample { url: string; last_crawl: string | null; status: "error" | "warning" | "valid"; issues: number }

type Key = "invalid" | "warning" | "valid";
const COLS: Record<Key, { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  invalid: { title: "Invalid", hint: "Can't be shown as rich results", ok: "Nothing invalid", tone: "bad", color: "#d93025", level: "RED" },
  warning: { title: "Warning", hint: "Valid, but can look better", ok: "No warnings", tone: "warn", color: "#e37400", level: "YELLOW" },
  valid: { title: "Valid", hint: "Eligible for rich results", ok: "Nothing valid yet", tone: "good", color: "#188038", level: "OK" },
};
const ORDER: Key[] = ["invalid", "warning", "valid"];
const VALID_CAP = 100;
const n = (value: number) => Number(value || 0).toLocaleString("en-US");
const short = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "");
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "Never");
const exKey = (status: SeoExample["status"]): Key => (status === "error" ? "invalid" : status);

function toHubModel(a: {
  type: string; issues: SeoEnhancementIssue[]; examples: SeoExample[]; issue?: string; counts: Record<Key, number>;
  onIssue: (message: string) => void; onOpenUrl: (row: SeoExample) => void;
}): HubModel {
  const field = (label: string, value: string) => ({ label, value: value || "—", note: null, url: null });
  const columns: HubColumn[] = ORDER.map(k => ({ key: `rich:${k}`, title: COLS[k].title, hint: COLS[k].hint, ok: COLS[k].ok, tone: COLS[k].tone, color: COLS[k].color }));
  const exampleItem = (row: SeoExample): HubItem => {
    const k = exKey(row.status);
    return {
      id: `seoe:url:${row.url}`, level: COLS[k].level, column: `rich:${k}`, title: short(row.url), tag: COLS[k].title, age: "",
      what: `${row.issues ? `${n(row.issues)} ${row.issues === 1 ? "issue" : "issues"} · ` : ""}crawled ${day(row.last_crawl)}`, tags: [],
      openProduct: () => a.onOpenUrl(row),
      detail: { title: short(row.url), subtitle: a.type, status: null, more: 0, note: null, table: null, link: { label: "Open URL", url: row.url },
        fields: [field("Status", COLS[k].title), field("Issues", n(row.issues)), field("Last crawled", day(row.last_crawl))] },
    };
  };
  let items: HubItem[];
  if (a.issue) items = a.examples.map(exampleItem);
  else {
    const issueItems = a.issues.map((i): HubItem => {
      const k: Key = i.severity === "ERROR" ? "invalid" : "warning";
      return {
        id: `seoe:issue:${a.type}:${i.message}`, level: COLS[k].level, column: `rich:${k}`, title: i.message, tag: COLS[k].title, age: "",
        what: `${n(i.items)} affected items`, tags: [{ text: a.type, tone: "info" }],
        openProduct: () => a.onIssue(i.message),
        detail: { title: i.message, subtitle: a.type, status: null, more: 0, note: null, table: null, link: null,
          fields: [field("Severity", COLS[k].title), field("Affected items", n(i.items)), field("Report", a.type)] },
      };
    });
    items = [...issueItems, ...a.examples.filter(r => r.status === "valid").slice(0, VALID_CAP).map(exampleItem)];
  }
  return {
    overall: a.counts.invalid ? "RED" : a.counts.warning ? "YELLOW" : "OK", glanceTitle: `${a.type} by status`,
    headline: a.issue ? `${items.length} ${items.length === 1 ? "URL" : "URLs"}` : `${a.issues.length} ${a.issues.length === 1 ? "issue" : "issues"}`,
    summary: `${n(a.counts.invalid)} invalid items`,
    nums: ORDER.map(k => ({ value: n(a.counts[k]), label: COLS[k].title, color: COLS[k].color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function SeoEnhancementsHealth({ type, issues, examples, issue, counts, search, toolbar, onIssue, onBack, fetchedAt }: {
  type: string; issues: SeoEnhancementIssue[]; examples: SeoExample[]; issue?: string; counts: Record<Key, number>;
  search: { value: string; onChange: (value: string) => void; placeholder: string }; toolbar?: ReactNode;
  onIssue: (message: string) => void; onBack: () => void; fetchedAt: string | Date | null;
}) {
  const { subtasks, apply } = useHubExtras("seo-enhancements");
  const model = useMemo(
    () => apply(toHubModel({ type, issues, examples, issue, counts, onIssue, onOpenUrl: row => window.open(row.url, "_blank", "noopener") })),
    [type, issues, examples, issue, counts, onIssue, apply]);
  if (!model) return null;
  const back = issue ? (
    <button type="button" className="tm-btn" onClick={onBack} title={`Back to ${type}`}><ArrowLeft size={14} aria-hidden />{issue}</button>
  ) : null;
  return <HealthHub kind="seo-enhancements" title={type} model={model} fetchedAt={fetchedAt} tagLabel="Report"
    refreshing={false} onRefresh={() => {}} embedded controlsInBand hideTitle hideRefresh externalSearch={search} toolbarExtra={toolbar} hideBuiltinFilters subtasks={subtasks} headerActions={back} />;
}
