/**
 * SEO — what's wrong in Google, the SEO bot's plan for each fix, the access it
 * needs and the ideas waiting for a Yes. Built from the SEO Communication
 * board; Search Console, PageSpeed and Shopify SEO data come next
 * (docs/rebuild/SEO_DATA.md). Data: backend/v2/sources/seo.py. Template: Audit.
 */
import type { AuditCheck, AuditConfig } from "../templates/audit/types";
import type { TreeRow } from "../types";
import { formatValue } from "../ui/format";

const num = (r: TreeRow, k: string) => (typeof r.fields[k] === "number" ? (r.fields[k] as number) : null);
const isPage = (r: TreeRow) => r.group === "pages";
/** Click rate a page should get at its position (rough industry curve). */
const expectedCtr = (pos: number) => (pos <= 1.5 ? 25 : pos <= 3 ? 12 : pos <= 5 ? 6 : pos <= 10 ? 2.5 : 1);

// Checks for live pages (shown with Sample numbers until Search Console is connected).
const checks: AuditCheck[] = [
  {
    key: "page-not-indexed",
    label: "Not in Google",
    severity: "problem",
    applies: isPage,
    fails: (r) => r.fields.indexed === "No",
    explain: () => "Google doesn't have this page, so it can't show it.",
    fix: (r) => [`Inspect ${r.title} in Search Console and read why it isn't indexed.`, "Fix the cause (noindex, canonical, thin copy or a redirect).", "Request indexing and check again in 7 days."],
    human: "Approve any change to the page's copy or links.",
  },
  {
    key: "page-low-ctr",
    label: "Shown a lot, clicked little",
    severity: "problem",
    applies: (r) => isPage(r) && (num(r, "impressions") ?? 0) >= 20000,
    fails: (r) => (num(r, "ctr") ?? 0) < expectedCtr(num(r, "position") ?? 20) / 2,
    explain: (r) => `${formatValue("percent", num(r, "ctr"))} click rate at position ${num(r, "position")}; pages there usually get about ${expectedCtr(num(r, "position") ?? 20)}%.`,
    fix: (r) => [`Pull the top searches for ${r.title} from Search Console.`, "Write 3 new titles and descriptions that match those searches (price, styles, sizes).", "Put the chosen one live and save the old text.", "Compare clicks after 4 weeks."],
    human: "Pick one of the 3 titles.",
  },
  {
    key: "page-near-page-1",
    label: "Close to page 1",
    severity: "attention",
    applies: (r) => isPage(r) && (num(r, "impressions") ?? 0) >= 10000,
    fails: (r) => {
      const p = num(r, "position") ?? 0;
      return p > 8 && p <= 15;
    },
    explain: (r) => `Average position ${num(r, "position")}. A small push moves it onto page 1, where most clicks are.`,
    fix: (r) => [`Add 150–250 words of useful copy to ${r.title} (styles, sizes, occasions).`, "Link to it from 3–5 related collections and guides.", "Check position again in 3 weeks."],
    human: "Approve the new copy before it goes live.",
  },
  {
    key: "page-title-long",
    label: "Title cut off in Google",
    severity: "attention",
    applies: isPage,
    fails: (r) => (num(r, "title_len") ?? 0) > 60,
    explain: (r) => `${num(r, "title_len")} characters; Google shows about 60.`,
    fix: ["Shorten the SEO title to under 60 characters with the main search first.", "Keep the brand at the end."],
  },
  {
    key: "page-slow",
    label: "Slow on mobile",
    severity: "attention",
    applies: isPage,
    fails: (r) => (num(r, "lcp") ?? 0) > 2.5,
    explain: (r) => `Main content shows after ${num(r, "lcp")} s on phones; good is under 2.5 s.`,
    fix: ["Find the heaviest images and scripts on the page (PageSpeed).", "Compress the hero image and lazy-load the rest.", "Remove app scripts the page doesn't use."],
    human: "Approve removing any app.",
  },
];

export const seo: AuditConfig = {
  key: "seo",
  auditBoard: true,
  bot: "seo-bot",
  title: "SEO",
  description: "What's stopping TDO's pages from showing and getting clicked in Google, the SEO bot's plan for each fix, and what it needs from us.",
  nameLabel: "Finding",
  searchPlaceholder: "Search finding, page or area…",
  checks,
  isIdle: (r) => r.fields.state === "Fixed" || r.fields.state === "Have" || r.fields.state === "Working",
  idleLabel: "Done",
  deriveTotals: (s) => ({ ctr: s.impressions ? Math.round((s.clicks / s.impressions) * 10000) / 100 : null }) as Record<string, number | null>,
  stats: [
    { label: "Open findings", key: "open", type: "number" },
    { label: "High priority", key: "high", type: "number" },
    { label: "Waiting for a Yes", key: "waiting", type: "number", hint: "Ideas and access waiting on a person" },
    { label: "Clicks (28 days)", key: "clicks", type: "number", hint: "Search Console, top pages" },
    { label: "Impressions", key: "impressions", type: "number" },
    { label: "Click rate", key: "ctr", type: "percent" },
  ],
  hiddenColumns: ["evidence", "found", "open", "high", "waiting", "impressions", "title_len", "indexed"],
  initialSort: { id: "_health", desc: true },
  popup: {
    kindOf: (r) => ({ issues: "SEO finding", access: "Access", ideas: "Idea", pages: "Page" })[r.group ?? ""] ?? "SEO",
    highlight: ["clicks", "ctr", "position", "lcp"],
    badgeFields: ["area", "store", "state"],
    tabs: [],
  },
};
