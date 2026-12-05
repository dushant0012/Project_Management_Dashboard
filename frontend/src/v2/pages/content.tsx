/**
 * Content — every blog, collection and product text the writers publish, with
 * its traffic, Google clicks, health score and keyword rank. Same data as the
 * old Content page. Data: backend/v2/sources/content.py.
 */
import type { MasterConfig } from "../templates/master/MasterTemplate";
import type { TreeRow } from "../types";

const healthTone = (n: number) => (n >= 70 ? "text-emerald-600 dark:text-emerald-300" : n >= 40 ? "text-amber-600 dark:text-amber-300" : "text-red-600 dark:text-red-300");

export const content: MasterConfig = {
  key: "content",
  bot: "content-bot",
  title: "Content",
  description: "Blogs, collection and product texts: who wrote them, and how they perform.",
  nameLabel: "Page",
  searchPlaceholder: "Search a page, writer, type or status…",
  noun: ["page", "pages"],
  pageSize: 100,
  dateRange: { defaultDays: 30 },
  checks: [],
  sectionLabels: { audit: "Main overview", audits: "Audit" },
  stats: [
    { label: "Pages", key: "items", type: "number", hint: "Pages matching the filters" },
    { label: "All pages", key: "all_items", type: "number" },
    { label: "Writers", key: "writers", type: "number" },
    { label: "Views (shown)", key: "views", type: "number", hint: "Page views in the chosen dates, for the pages on screen" },
    { label: "Clicks (shown)", key: "clicks", type: "number", hint: "Google clicks in the chosen dates, for the pages on screen" },
  ],
  storeLabel: (s) => s,
  renderers: {
    health: (r: TreeRow) => {
      const n = r.fields.health as number | null;
      return n === null || n === undefined ? <span className="text-dark-text3">–</span> : <span className={`font-semibold tabular-nums ${healthTone(n)}`}>{Math.round(n)}</span>;
    },
    kw_change: (r: TreeRow) => {
      const n = r.fields.kw_change as number | null;
      if (n === null || n === undefined || n === 0) return <span className="text-dark-text3">–</span>;
      return <span className={`tabular-nums ${n > 0 ? "text-emerald-600 dark:text-emerald-300" : "text-red-600 dark:text-red-300"}`}>{n > 0 ? "+" : ""}{n}</span>;
    },
  },
  hiddenColumns: ["process", "ai_human", "kw_change", "revenue", "url"],
  initialSort: { id: "date", desc: true },
  views: [
    { key: "work", label: "Work", columns: ["type", "status", "employee", "date", "process", "ai_human"] },
    { key: "traffic", label: "Traffic", columns: ["type", "pageviews", "impressions", "clicks", "avg_time", "health", "revenue"] },
    { key: "seo", label: "Keywords", columns: ["type", "kw_volume", "kw_position", "kw_change", "health"] },
  ],
  popup: {
    kindOf: (r) => String(r.fields.type ?? "Page"),
    highlight: ["pageviews", "clicks", "health", "kw_position", "employee", "date"],
    badgeFields: ["type", "status"],
    tabs: [],
  },
};
