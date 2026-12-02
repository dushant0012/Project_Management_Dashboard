/*
 * Search Console › Sitemaps in the shared health layout (HealthHub), a child of the Audit Template like the other
 * audit-style pages. The status of a sitemap (the page's Status pill: Success / Has errors / Has warnings / Pending)
 * is the board's column; one card per submitted sitemap.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

export interface SeoSitemap {
  path: string; type: string; is_index: boolean; is_pending: boolean;
  last_submitted: string | null; last_downloaded: string | null;
  errors: number; warnings: number; pages: number; images: number; videos: number;
}

type Status = "errors" | "warnings" | "pending" | "success";
const STATUSES: Record<Status, { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  errors: { title: "Has errors", hint: "Google reported errors reading it", ok: "No sitemaps with errors", tone: "bad", color: "#E5484D", level: "RED" },
  warnings: { title: "Has warnings", hint: "Read, with warnings", ok: "No sitemaps with warnings", tone: "warn", color: "#F59E0B", level: "YELLOW" },
  pending: { title: "Pending", hint: "Submitted, not read yet", ok: "Nothing pending", tone: "muted", color: "#8A93A3", level: "OK" },
  success: { title: "Success", hint: "Read without problems", ok: "No sitemaps here", tone: "good", color: "#10B981", level: "OK" },
};
const ORDER: Status[] = ["errors", "warnings", "pending", "success"];

const statusOf = (s: SeoSitemap): Status => (s.is_pending ? "pending" : s.errors ? "errors" : s.warnings ? "warnings" : "success");
const stamp = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");
const int = (value: number) => (Number(value) || 0).toLocaleString("en-US");
const shortPath = (path: string) => path.replace(/^https?:\/\/(www\.)?/, "");

function toHubModel(rows: SeoSitemap[]): HubModel {
  const columns: HubColumn[] = ORDER.map(status => ({
    key: `status:${status}`, title: STATUSES[status].title, hint: STATUSES[status].hint, ok: STATUSES[status].ok, tone: STATUSES[status].tone, color: STATUSES[status].color,
  }));
  const items = rows.map((row): HubItem => {
    const status = statusOf(row);
    const kind = row.is_index ? "Index" : "Sitemap";
    const field = (label: string, value: string, url: string | null = null) => ({ label, value, note: null, url });
    const tags: HubItem["tags"] = [{ text: kind, tone: "info" }];
    if (row.errors) tags.push({ text: `${row.errors} errors`, tone: "bad" });
    if (row.warnings) tags.push({ text: `${row.warnings} warnings`, tone: "warn" });
    return {
      id: `sitemap:${row.path}`, level: STATUSES[status].level, column: `status:${status}`, title: shortPath(row.path), tag: kind, age: "",
      what: `${kind} · submitted ${stamp(row.last_submitted)} · last read ${stamp(row.last_downloaded)} · ${int(row.pages)} pages · ${int(row.images)} images · ${int(row.videos)} videos`,
      tags,
      detail: { title: shortPath(row.path), subtitle: STATUSES[status].title, status: null, more: 0, note: null, table: null, link: null,
        fields: [field("Sitemap", row.path, row.path), field("Type", kind), field("Submitted", stamp(row.last_submitted)), field("Last read", stamp(row.last_downloaded)),
          field("Errors", int(row.errors)), field("Warnings", int(row.warnings)), field("Pages", int(row.pages)), field("Images", int(row.images)), field("Videos", int(row.videos))] },
    };
  });
  const per = (status: Status) => rows.filter(row => statusOf(row) === status).length;
  return {
    overall: per("errors") ? "RED" : per("warnings") ? "YELLOW" : "OK", glanceTitle: "Sitemaps by status",
    headline: `${rows.length} ${rows.length === 1 ? "sitemap" : "sitemaps"}`, summary: `${per("errors")} with errors`,
    nums: ORDER.map(status => ({ value: String(per(status)), label: STATUSES[status].title, color: STATUSES[status].color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function SeoSitemapsHealth({ rows, search, toolbar, fetchedAt, refreshing, onRefresh, headerActions }: {
  rows: SeoSitemap[]; search: { value: string; onChange: (value: string) => void; placeholder: string }; toolbar?: ReactNode;
  fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("seo-sitemaps");
  const model = useMemo(() => apply(toHubModel(rows)), [rows, apply]);
  if (!model) return null;
  return <HealthHub kind="seo-sitemaps" title="Sitemaps" model={model} fetchedAt={fetchedAt} tagLabel="Type"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand hideTitle hideRefresh externalSearch={search} toolbarExtra={toolbar} hideBuiltinFilters subtasks={subtasks} headerActions={headerActions} />;
}
