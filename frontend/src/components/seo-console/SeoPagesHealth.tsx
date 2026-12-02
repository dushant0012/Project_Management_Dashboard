/*
 * SEO › Pages (page indexing) in the shared health layout (HealthHub), a child of the Audit Template.
 * Without a reason picked, each card is one reason pages are not indexed (columns: Errors / Not indexed); a card opens that
 * reason's drill-down. With a reason picked, each card is an affected page (columns: Errors / Not indexed / Indexed).
 */
import { useMemo, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

export interface SeoPageRow {
  url: string; verdict: string | null; coverage: string | null; last_crawl: string | null;
  crawled_as: string | null; google_canonical: string | null; user_canonical: string | null;
}
export interface SeoReason { reason: string; pages: number }

const COLS: Record<"error" | "ni" | "ok", { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  error: { title: "Errors", hint: "Stop pages from being indexed", ok: "No errors", tone: "bad", color: "#d93025", level: "RED" },
  ni: { title: "Not indexed", hint: "Why pages are not in Google", ok: "Nothing here", tone: "muted", color: "#80868b", level: "YELLOW" },
  ok: { title: "Indexed", hint: "Pages in the Google index", ok: "Nothing here", tone: "good", color: "#188038", level: "OK" },
};
const n = (value: number) => Number(value || 0).toLocaleString("en-US");
const short = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "");
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "Never");
const WEBSITE_CAUSE = /redirect|noindex|robots|canonical|404|4xx|5xx|soft|error|blocked/i;
export const isErrorReason = (r: string) => /404|5xx|error|blocked|soft/i.test(r);

function toHubModel(a: {
  reasons: SeoReason[]; pages: SeoPageRow[]; issue?: string; indexed: number;
  onIssue: (reason: string) => void; onOpenPage: (row: SeoPageRow) => void;
}): HubModel {
  const field = (label: string, value: string) => ({ label, value: value || "—", note: null, url: null });
  const keys = a.issue ? (["error", "ni", "ok"] as const) : (["error", "ni"] as const);
  const columns: HubColumn[] = keys.map(k => ({ key: `idx:${k}`, title: COLS[k].title, hint: COLS[k].hint, ok: COLS[k].ok, tone: COLS[k].tone, color: COLS[k].color }));
  let items: HubItem[];
  if (!a.issue) {
    items = a.reasons.map((r): HubItem => {
      const k = isErrorReason(r.reason) ? "error" : "ni";
      const source = WEBSITE_CAUSE.test(r.reason) ? "Website" : "Google systems";
      return {
        id: `seop:reason:${r.reason}`, level: COLS[k].level, column: `idx:${k}`, title: r.reason, tag: COLS[k].title, age: "",
        what: `${n(r.pages)} pages · ${source}`, tags: [{ text: source, tone: "info" }],
        openProduct: () => a.onIssue(r.reason),
        detail: { title: r.reason, subtitle: source, status: null, more: 0, note: null, table: null, link: null,
          fields: [field("Pages", n(r.pages)), field("Source", source), field("Severity", COLS[k].title)] },
      };
    });
  } else {
    items = a.pages.map((p): HubItem => {
      const k = p.verdict === "PASS" ? "ok" : isErrorReason(p.coverage ?? "") ? "error" : "ni";
      return {
        id: `seop:url:${p.url}`, level: COLS[k].level, column: `idx:${k}`, title: short(p.url), tag: COLS[k].title, age: "",
        what: `${p.coverage ?? "—"} · crawled ${day(p.last_crawl)}`, tags: p.crawled_as ? [{ text: p.crawled_as, tone: "neutral" }] : [],
        openProduct: () => a.onOpenPage(p),
        detail: { title: short(p.url), subtitle: p.coverage ?? "", status: null, more: 0, note: null, table: null, link: { label: "Open URL", url: p.url },
          fields: [field("Status", p.coverage ?? ""), field("Last crawled", day(p.last_crawl)), field("Google canonical", p.google_canonical ?? ""), field("User canonical", p.user_canonical ?? "")] },
      };
    });
  }
  const errorPages = a.reasons.filter(r => isErrorReason(r.reason)).reduce((s, r) => s + r.pages, 0);
  const otherPages = a.reasons.filter(r => !isErrorReason(r.reason)).reduce((s, r) => s + r.pages, 0);
  return {
    overall: errorPages ? "RED" : otherPages ? "YELLOW" : "OK", glanceTitle: "Pages by indexing status",
    headline: a.issue ? `${items.length} ${items.length === 1 ? "page" : "pages"}` : `${a.reasons.length} ${a.reasons.length === 1 ? "reason" : "reasons"}`,
    summary: `${n(errorPages)} pages with errors`,
    nums: [{ value: n(errorPages), label: "Errors", color: COLS.error.color }, { value: n(otherPages), label: "Not indexed", color: COLS.ni.color },
      { value: n(a.indexed), label: "Indexed", color: COLS.ok.color }],
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function SeoPagesHealth({ reasons, pages, issue, indexed, search, toolbar, onIssue, onBack, fetchedAt }: {
  reasons: SeoReason[]; pages: SeoPageRow[]; issue?: string; indexed: number;
  search: { value: string; onChange: (value: string) => void; placeholder: string }; toolbar?: ReactNode;
  onIssue: (reason: string) => void; onBack: () => void; fetchedAt: string | Date | null;
}) {
  const { subtasks, apply } = useHubExtras("seo-pages");
  const model = useMemo(
    () => apply(toHubModel({ reasons, pages, issue, indexed, onIssue, onOpenPage: row => window.open(row.url, "_blank", "noopener") })),
    [reasons, pages, issue, indexed, onIssue, apply]);
  if (!model) return null;
  const back = issue ? (
    <button type="button" className="tm-btn" onClick={onBack} title="Back to all reasons"><ArrowLeft size={14} aria-hidden />{issue}</button>
  ) : null;
  return <HealthHub kind="seo-pages" title="SEO Pages" model={model} fetchedAt={fetchedAt} tagLabel="Reason"
    refreshing={false} onRefresh={() => {}} embedded controlsInBand hideTitle hideRefresh externalSearch={search} toolbarExtra={toolbar} hideBuiltinFilters subtasks={subtasks} headerActions={back} />;
}
