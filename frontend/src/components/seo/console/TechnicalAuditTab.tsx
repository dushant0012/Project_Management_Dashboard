import { ColumnVisibilityMenu } from "../../table/ColumnVisibilityMenu";

import ColorableTable from "../../table/ColorableTable";
import PageSkeleton from "../../ui/PageSkeleton";
import { SkBlock, SkKpiTile, SkTable } from "../../ui/SkeletonPrimitives";
/**
 * TechnicalAuditTab.tsx
 *
 * GSC Technical Audit tab — displays all site health issues sourced from
 * Google Search Console APIs (URL Inspection, Search Analytics, Sitemaps).
 *
 * Issue categories:
 *   indexing     — 404, noindex, blocked, crawled/discovered not indexed
 *   canonical    — missing/incorrect canonical
 *   schema       — invalid product schema, missing price/availability
 *   crawl_health — never crawled, desktop-only, stale crawl
 *   sitemap      — sitemap errors, warnings, stale, missing URL
 *   orphan       — indexed pages with no internal links
 */
import React, { useState, useMemo } from "react";
import { useUserPreferenceState } from "../../../hooks/useUserPreferenceState";
import { AlertTriangle, CheckCircle2, XCircle, Info, RefreshCw, Search, ExternalLink, Clock, Layers, Link2, FileText, Map as MapIcon, Download, ShieldAlert, Package, ArrowUpDown, ArrowDown, ArrowUp, RotateCcw } from "lucide-react";
import { useGetGSCAuditQuery, useSyncSitemapMutation } from "../../../store/seoApi";
import { PRODUCT_TABLE_HEADER_PILL as TH_PILL, ProductTablePagination } from "../../../components/ProductTableChrome";

// ── Types ─────────────────────────────────────────────────────────────────
interface AuditIssue {
  resource_type: string;
  url: string;
  full_url: string;
  issue: string;
  issue_category: string;
  severity: "critical" | "warning" | "info";
  // optional extras from backend
  query?: string;
  last_crawl?: string;
  days_since_crawl?: number;
  crawled_as?: string;
  user_canonical?: string;
  google_canonical?: string;
  schema_type?: string;
  schema_message?: string;
  sitemap_errors?: number;
  sitemap_warnings?: number;
  // NEW: fields for detail drawer (populated when backend returns detail)
  verdict?: string;
  coverage_state?: string;
  page_fetch_state?: string;
  indexing_state?: string;
  robots_txt_state?: string;
  referring_urls_count?: number;
  sitemap_membership?: boolean;
  mobile_usability_verdict?: string;
  mobile_usability_issues?: number;
  amp_verdict?: string;
  amp_issues?: number;
  raw_inspection?: Record<string, any>;
}

interface AuditSummary {
  total: number;
  critical: number;
  warning: number;
  info: number;
  by_category: Record<string, number>;
  by_severity: Record<string, number>;
  by_resource_type: Record<string, number>;
}

interface Props {
  startDate: string;
  endDate: string;
}

// ── Constants ─────────────────────────────────────────────────────────────
const CATEGORY_CONFIG: Record<
  string,
  { label: string; Icon: React.FC<any>; color: string; bg: string; border: string }
> = {
  all: {
    label: "All Issues",
    Icon: Layers,
    color: "text-indigo-400",
    bg: "bg-indigo-500/10",
    border: "border-indigo-500/30",
  },
  indexing: {
    label: "Indexing",
    Icon: FileText,
    color: "text-rose-400",
    bg: "bg-rose-500/10",
    border: "border-rose-500/30",
  },
  canonical: {
    label: "Canonical",
    Icon: Link2,
    color: "text-amber-400",
    bg: "bg-amber-500/10",
    border: "border-amber-500/30",
  },
  schema: {
    label: "Schema",
    Icon: ShieldAlert,
    color: "text-violet-400",
    bg: "bg-violet-500/10",
    border: "border-violet-500/30",
  },
  crawl_health: {
    label: "Crawl Health",
    Icon: Clock,
    color: "text-sky-400",
    bg: "bg-sky-500/10",
    border: "border-sky-500/30",
  },
  sitemap: {
    label: "Sitemap",
    Icon: MapIcon,
    color: "text-emerald-400",
    bg: "bg-emerald-500/10",
    border: "border-emerald-500/30",
  },
  orphan: {
    label: "Orphan Pages",
    Icon: Package,
    color: "text-orange-400",
    bg: "bg-orange-500/10",
    border: "border-orange-500/30",
  },
};

const RESOURCE_TYPES = ["All", "Product", "Collection", "Blog", "Page", "Sitemap", "Homepage", "Other", "404 Errors"];
const SEVERITIES = ["All", "critical", "warning", "info"];
const PAGE_SIZE = 50;
const STORE_ORIGIN = "https://www.thedressoutlet.com";

interface GroupedAuditItem {
  key: string;
  url: string;
  full_url: string;
  resource_type: string;
  issues: Array<{
    issue: string;
    category: string;
    severity: "critical" | "warning" | "info";
  }>;
  categories: string[];
  highestSeverity: "critical" | "warning" | "info";
  primaryCategory: string;
  query?: string;
  last_crawl?: string;
  days_since_crawl?: number;
  crawled_as?: string;
  user_canonical?: string;
  google_canonical?: string;
  schema_type?: string;
  schema_message?: string;
  sitemap_errors?: number;
  sitemap_warnings?: number;
  verdict?: string;
  coverage_state?: string;
  page_fetch_state?: string;
  indexing_state?: string;
  robots_txt_state?: string;
  referring_urls_count?: number;
  sitemap_membership?: boolean;
  mobile_usability_verdict?: string;
  mobile_usability_issues?: number;
  amp_verdict?: string;
  amp_issues?: number;
  raw_inspection?: Record<string, any>;
}

function getStorefrontUrl(row: Pick<AuditIssue, "url" | "full_url">): string {
  const rawUrl = String(row.full_url || row.url || "").trim();
  if (!rawUrl) return "";

  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.hostname.includes("search.google.com")) {
        const inspectedUrl = parsed.searchParams.get("id");
        return inspectedUrl || rawUrl;
      }
    } catch {
      return rawUrl;
    }
    return rawUrl;
  }

  return rawUrl.startsWith("/") ? `${STORE_ORIGIN}${rawUrl}` : `${STORE_ORIGIN}/${rawUrl}`;
}

function getDisplayUrl(row: Pick<AuditIssue, "url" | "full_url">): string {
  const displayUrl = String(row.url || "").trim();
  if (displayUrl) return displayUrl;

  const storefrontUrl = getStorefrontUrl(row);
  if (!storefrontUrl) return "";

  try {
    const parsed = new URL(storefrontUrl);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return storefrontUrl.replace(STORE_ORIGIN, "");
  }
}

function normalizeUrlForCompare(url?: string): string {
  if (!url) return "";
  let u = url.trim().toLowerCase();
  u = u.replace(/^https?:\/\/(www\.)?thedressoutlet\.com/, "");
  if (u.length > 1 && u.endsWith("/")) {
    u = u.slice(0, -1);
  }
  return u;
}

// ── Severity badge ─────────────────────────────────────────────────────────
function SeverityBadge({ severity }: { severity: string }) {
  if (severity === "critical") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-600 border border-red-600 px-2 py-0.5 text-[10px] font-semibold text-white">
        <XCircle size={9} /> Critical
      </span>
    );
  }
  if (severity === "warning") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-600 border border-amber-600 px-2 py-0.5 text-[10px] font-semibold text-white">
        <AlertTriangle size={9} /> Warning
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-dark-accent border border-dark-accent px-2 py-0.5 text-[10px] font-semibold text-white">
      <Info size={9} /> Info
    </span>
  );
}

// ── Resource type pill ────────────────────────────────────────────────────
function ResourceTypePill({ type }: { type: string }) {
  const colorMap: Record<string, string> = {
    Product:    "bg-dark-accent !text-white border-dark-accent",
    Collection: "bg-emerald-600 !text-white border-emerald-600",
    Blog:       "bg-amber-600 !text-white border-amber-600",
    Page:       "bg-violet-600 !text-white border-violet-600",
    Sitemap:    "bg-sky-600 !text-white border-sky-600",
    Homepage:   "bg-pink-600 !text-white border-pink-600",
  };
  const cls = colorMap[type] || "bg-dark-accent !text-white border-dark-accent";
  return (
    <span className={`inline-block rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${cls}`}>
      {type}
    </span>
  );
}

// ── Category icon chip ────────────────────────────────────────────────────
function CategoryChip({ category }: { category: string }) {
  const cfg = CATEGORY_CONFIG[category] || CATEGORY_CONFIG.all;
  const Icon = cfg.Icon;
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-dark-accent bg-dark-accent px-1.5 py-0.5 text-[10px] font-medium !text-white">
      <Icon size={9} />
      {cfg.label}
    </span>
  );
}

// ── Loading skeleton ──────────────────────────────────────────────────────
function AuditSkeleton() {
  return (
    <PageSkeleton name="GSC technical audit" className="!min-h-0">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map(index => <SkKpiTile key={index} height={80} />)}</div>
        <SkBlock width="100%" height={40} />
        <SkTable columns={["Type", "URL / Resource", "Issue", "Category", "Severity"].map(label => ({ key: label, label, kind: "text", width: label === "URL / Resource" ? "36%" : "16%" }))} rows={8} rowHeight={44} headerHeight={36} />
      </div>
    </PageSkeleton>
  );
}


const COLUMN_LABELS = {
  type: "Type",
  url: "URL / Resource",
  issue: "Issue",
  category: "Category",
  severity: "Severity",
};

const DEFAULT_VISIBLE_COLUMNS = {
  type: true,
  url: true,
  issue: true,
  category: true,
  severity: true,
};

// ── Main Component ─────────────────────────────────────────────────────────
export default function TechnicalAuditTab({ startDate, endDate }: Props) {
  // ── State ───────────────────────────────────────────────────────────────
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [activeResourceType, setActiveResourceType] = useUserPreferenceState<string>("seo.technical.resourceType", "All");
  const [activeSeverity, setActiveSeverity] = useUserPreferenceState<string>("seo.technical.severity", "All");
  const [selectedIssueFilter, setSelectedIssueFilter] = useUserPreferenceState<string>("seo.technical.issue", "All");
  const [urlSearch, setUrlSearch] = useUserPreferenceState<string>("seo.technical.search", "");
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [forceRefetch, setForceRefetch] = useState<number>(0);
  const [visibleColumns, setVisibleColumns] = useUserPreferenceState("seo.technical.visibleColumns", DEFAULT_VISIBLE_COLUMNS);
  const [showColumnsDropdown, setShowColumnsDropdown] = useState(false);
  const [sortField, setSortField] = useUserPreferenceState<string | null>("seo.technical.sortField", null);
  const [sortDirection, setSortDirection] = useUserPreferenceState<"asc" | "desc">("seo.technical.sortDirection", "desc");

  // ── Data ────────────────────────────────────────────────────────────────
  const { data, isFetching, isError, refetch } = useGetGSCAuditQuery(
    { startDate, endDate, force: forceRefetch > 0, refreshKey: forceRefetch, detail: true },
    { refetchOnMountOrArgChange: true },
  );

  // Sitemap sync mutation
  const [syncSitemapMutation, { isLoading: isSyncing }] = useSyncSitemapMutation();

  const issues: AuditIssue[]    = data?.issues  || [];
  const summary: AuditSummary   = data?.summary || {
    total: 0, critical: 0, warning: 0, info: 0,
    by_category: {}, by_severity: {}, by_resource_type: {},
  };
  const lastUpdated: string      = data?.last_updated || "";
  const totalInspected: number   = data?.total_inspected || 0;
  const totalUrls: number        = data?.total_urls || 0;
  const dataSources              = data?.data_sources || {};
  const isCached: boolean        = !!data?._cached;
  const tokenError: boolean      = !!data?.token_error || !!dataSources?.token_error;
  const authErrorMessage: string = data?.auth_error_message || "";
  const quotaExceeded: boolean   = !!data?.quota_exceeded || !!dataSources?.url_inspection_quota_exceeded;
  const syncStatus: string       = data?.sync_status || "";
  const newInspected: number     = data?.new_inspected ?? -1;

  // 24-hour cooldown: disable Sync button if a successful sync occurred within 24 hours.
  // Must NOT disable if there is a token issue, quota exceeded, error, no data,
  // or if 0 new URLs were inspected / no new URLs came.
  const syncCooldown = useMemo(() => {
    if (
      !lastUpdated ||
      totalInspected === 0 ||
      tokenError ||
      quotaExceeded ||
      isError ||
      syncStatus === "quota_exceeded" ||
      syncStatus === "token_error" ||
      syncStatus === "no_new_urls" ||
      syncStatus === "failed" ||
      newInspected === 0
    ) {
      return { active: false, remainingHours: 0 };
    }
    const lastTime = new Date(lastUpdated).getTime();
    if (isNaN(lastTime)) return { active: false, remainingHours: 0 };

    const elapsedMs = Date.now() - lastTime;
    const cooldownMs = 24 * 60 * 60 * 1000;
    if (elapsedMs < cooldownMs && elapsedMs >= 0) {
      const remainingHours = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / (60 * 60 * 1000)));
      return { active: true, remainingHours };
    }
    return { active: false, remainingHours: 0 };
  }, [lastUpdated, totalInspected, tokenError, quotaExceeded, isError, syncStatus, newInspected]);

  const severityWeight = { critical: 3, warning: 2, info: 1 };

  // Group flat issues by unique URL
  const groupedRows: GroupedAuditItem[] = useMemo(() => {
    const map = new Map<string, GroupedAuditItem>();

    issues.forEach((item) => {
      const urlKey = (item.full_url || item.url || "").trim();
      if (!urlKey) return;

      let existing = map.get(urlKey);
      if (!existing) {
        existing = {
          key: urlKey,
          url: item.url,
          full_url: item.full_url,
          resource_type: item.resource_type || "Other",
          issues: [],
          categories: [],
          highestSeverity: item.severity || "info",
          primaryCategory: item.issue_category || "indexing",
          query: item.query,
          last_crawl: item.last_crawl,
          days_since_crawl: item.days_since_crawl,
          crawled_as: item.crawled_as,
          user_canonical: item.user_canonical,
          google_canonical: item.google_canonical,
          schema_type: item.schema_type,
          schema_message: item.schema_message,
          sitemap_errors: item.sitemap_errors,
          sitemap_warnings: item.sitemap_warnings,
          verdict: item.verdict,
          coverage_state: item.coverage_state,
          page_fetch_state: item.page_fetch_state,
          indexing_state: item.indexing_state,
          robots_txt_state: item.robots_txt_state,
          referring_urls_count: item.referring_urls_count,
          sitemap_membership: item.sitemap_membership,
          mobile_usability_verdict: item.mobile_usability_verdict,
          mobile_usability_issues: item.mobile_usability_issues,
          amp_verdict: item.amp_verdict,
          amp_issues: item.amp_issues,
          raw_inspection: item.raw_inspection,
        };
        map.set(urlKey, existing);
      } else {
        // Merge missing inspection fields if this item has them
        if (!existing.verdict && item.verdict) existing.verdict = item.verdict;
        if (!existing.coverage_state && item.coverage_state) existing.coverage_state = item.coverage_state;
        if (!existing.last_crawl && item.last_crawl) existing.last_crawl = item.last_crawl;
        if (existing.days_since_crawl === undefined && item.days_since_crawl !== undefined) existing.days_since_crawl = item.days_since_crawl;
        if (!existing.user_canonical && item.user_canonical) existing.user_canonical = item.user_canonical;
        if (!existing.google_canonical && item.google_canonical) existing.google_canonical = item.google_canonical;
        if (!existing.schema_message && item.schema_message) existing.schema_message = item.schema_message;
        if (!existing.raw_inspection && item.raw_inspection) existing.raw_inspection = item.raw_inspection;
      }

      // Add issue if not already in existing.issues
      if (item.issue && !existing.issues.some((i) => i.issue === item.issue)) {
        existing.issues.push({
          issue: item.issue,
          category: item.issue_category,
          severity: item.severity,
        });
      }

      // Track categories
      if (item.issue_category && !existing.categories.includes(item.issue_category)) {
        existing.categories.push(item.issue_category);
      }

      // Update highest severity
      const currentWeight = severityWeight[existing.highestSeverity] || 0;
      const itemWeight = severityWeight[item.severity] || 0;
      if (itemWeight > currentWeight) {
        existing.highestSeverity = item.severity;
      }
    });

    return Array.from(map.values());
  }, [issues]);

  // Gather unique issues list
  const uniqueIssues = useMemo(() => {
    const set = new Set<string>();
    issues.forEach((iss) => {
      if (iss.issue) {
        set.add(iss.issue);
      }
    });
    return Array.from(set).sort();
  }, [issues]);

  // ── Filtering ───────────────────────────────────────────────────────────
  const filtered = useMemo(() => {
    const hasCategoryFilter = activeCategory !== "all";
    const hasSeverityFilter = activeSeverity !== "All";
    const hasIssueFilter = selectedIssueFilter !== "All";
    const searchLower = urlSearch.trim().toLowerCase();

    const result: GroupedAuditItem[] = [];

    for (const r of groupedRows) {
      // 1. Resource Type filter
      if (activeResourceType === "404 Errors") {
        const is404 =
          r.issues.some((i) => i.issue.toLowerCase().includes("404")) ||
          r.url.toLowerCase().includes("404");
        if (!is404) continue;
      } else if (activeResourceType !== "All") {
        if (r.resource_type !== activeResourceType) continue;
      }

      // 2. Filter the issues within this row according to the active filters
      const matchedIssues = r.issues.filter((i) => {
        if (hasCategoryFilter && i.category !== activeCategory) return false;
        if (hasSeverityFilter && i.severity !== activeSeverity) return false;
        if (hasIssueFilter && i.issue !== selectedIssueFilter) return false;
        return true;
      });

      // If no issues match the filters, skip this URL
      if (matchedIssues.length === 0) continue;

      // 3. Search query filter
      if (searchLower) {
        const matchesUrl = r.url.toLowerCase().includes(searchLower);
        const matchesIssue = matchedIssues.some((i) =>
          i.issue.toLowerCase().includes(searchLower)
        );
        if (!matchesUrl && !matchesIssue) continue;
      }

      // 4. Compute displayed categories & highestSeverity based on matchedIssues
      let highestSeverity: "critical" | "warning" | "info" = "info";
      let highestWeight = 0;
      const matchedCategories: string[] = [];

      for (const iss of matchedIssues) {
        if (iss.category && !matchedCategories.includes(iss.category)) {
          matchedCategories.push(iss.category);
        }
        const weight = severityWeight[iss.severity] || 0;
        if (weight > highestWeight) {
          highestWeight = weight;
          highestSeverity = iss.severity;
        }
      }

      result.push({
        ...r,
        issues: matchedIssues,
        categories: matchedCategories.length > 0 ? matchedCategories : r.categories,
        highestSeverity,
        primaryCategory: matchedIssues[0]?.category || r.primaryCategory,
      });
    }

    return result;
  }, [
    groupedRows,
    activeCategory,
    activeResourceType,
    activeSeverity,
    selectedIssueFilter,
    urlSearch,
  ]);

  // ── CSV Exporter ────────────────────────────────────────────────────────
  const handleDownloadCSV = () => {
    if (sorted.length === 0) return;

    const headers = ["Resource Type", "URL", "Issue", "Category", "Severity", "Details"];

    const rows = sorted.flatMap((row) =>
      row.issues.map((iss) => [
        row.resource_type,
        row.full_url || row.url,
        iss.issue,
        iss.category,
        iss.severity,
        [
          row.query ? `Query: ${row.query}` : "",
          row.days_since_crawl !== undefined ? `${row.days_since_crawl} days since crawl` : "",
          row.user_canonical ? `Declared Canonical: ${row.user_canonical}` : "",
          row.google_canonical ? `Google Canonical: ${row.google_canonical}` : "",
          row.schema_message ? `Schema Error: ${row.schema_message}` : ""
        ].filter(Boolean).join(" | ")
      ])
    );

    const csvContent = [
      headers.join(","),
      ...rows.map((r) => r.map((val) => `"${String(val).replace(/"/g, '""')}"`).join(","))
    ].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `gsc_technical_audit_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const sorted = useMemo(() => {
    if (!sortField) return filtered;
    const arr = [...filtered];
    return arr.sort((a, b) => {
      // Special severity order: critical > warning > info
      if (sortField === "severity") {
        const aWeight = severityWeight[a.highestSeverity] ?? 0;
        const bWeight = severityWeight[b.highestSeverity] ?? 0;
        return sortDirection === "asc" ? aWeight - bWeight : bWeight - aWeight;
      }

      if (sortField === "issue") {
        const aCount = a.issues.length;
        const bCount = b.issues.length;
        if (aCount !== bCount) {
          return sortDirection === "asc" ? aCount - bCount : bCount - aCount;
        }
        const aFirst = a.issues[0]?.issue || "";
        const bFirst = b.issues[0]?.issue || "";
        return sortDirection === "asc" ? aFirst.localeCompare(bFirst) : bFirst.localeCompare(aFirst);
      }

      if (sortField === "issue_category") {
        const aCat = a.primaryCategory || a.categories[0] || "";
        const bCat = b.primaryCategory || b.categories[0] || "";
        return sortDirection === "asc" ? aCat.localeCompare(bCat) : bCat.localeCompare(aCat);
      }

      let aVal = (a as any)[sortField] ?? "";
      let bVal = (b as any)[sortField] ?? "";

      if (typeof aVal === "string" && typeof bVal === "string") {
        return sortDirection === "asc" ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
      }
      return sortDirection === "asc"
        ? (aVal > bVal ? 1 : aVal < bVal ? -1 : 0)
        : (bVal > aVal ? 1 : bVal < aVal ? -1 : 0);
    });
  }, [filtered, sortField, sortDirection]);

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDirection("desc");
    }
    setCurrentPage(1);
  };

  const renderSortableHeader = (field: string, label: string, extraClasses: string = "") => {
    const active = sortField === field;
    const isDesc = sortDirection === "desc";
    const Icon = !active ? ArrowUpDown : isDesc ? ArrowDown : ArrowUp;
    return (
      <th
        className={`sticky top-0 bg-dark-bg2 z-20 py-2.5 px-2 text-center font-semibold border-b-2 border-dark-border ${extraClasses}`}
      >
        <button
          type="button"
          onClick={() => handleSort(field)}
          title={`Sort by ${label.toLowerCase()}`}
          className={`${TH_PILL} cursor-pointer ${
            active ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200" : ""
          } hover:bg-indigo-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500`}
        >
          <span>{label}</span>
          <Icon size={10} className="shrink-0" />
        </button>
      </th>
    );
  };

  // ── Pagination ──────────────────────────────────────────────────────────
  const totalPages   = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage     = Math.min(currentPage, totalPages);
  const pageStart    = (safePage - 1) * PAGE_SIZE;
  const pageRows     = sorted.slice(pageStart, pageStart + PAGE_SIZE);

  function handleFilter<T>(setter: (v: T) => void, value: T) {
    setter(value);
    setCurrentPage(1);
  }

  // ── Error state ──────────────────────────────────────────────────────────
  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-4">
        <XCircle size={36} className="text-rose-400" />
        <p className="text-sm text-dark-text3">Failed to load GSC audit data.</p>
        <button
          onClick={() => refetch()}
          className="flex items-center gap-1.5 text-xs text-indigo-400 hover:text-indigo-300 border border-indigo-500/30 rounded-lg px-3 py-1.5"
        >
          <RefreshCw size={12} /> Retry
        </button>
      </div>
    );
  }

  // ── Initial loading (no data yet) ────────────────────────────────────────
  if (isFetching && !data) {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2 mb-4">
          <RefreshCw size={13} className="text-indigo-400" />
          <span className="text-xs text-dark-text3">
            Running GSC audit — inspecting URLs in batches…
          </span>
        </div>
        <AuditSkeleton />
      </div>
    );
  }

  // ── Category tabs ─────────────────────────────────────────────────────
  const categoryEntries = Object.entries(CATEGORY_CONFIG);

  return (
    <div className="space-y-5">

      {/* ── Header bar ─────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <p className="text-[11px] text-dark-text3">
            {totalInspected > 0 && `${totalInspected.toLocaleString()} of ${totalUrls.toLocaleString()} URLs inspected · `}
            {dataSources.sitemap_urls !== undefined && `${dataSources.sitemap_urls.toLocaleString()} sitemap URLs · `}
            {dataSources.analytics_urls !== undefined && `${dataSources.analytics_urls.toLocaleString()} GSC page URLs · `}
            {lastUpdated && totalInspected > 0 && (
              <>Last updated {new Date(lastUpdated).toLocaleString()} · </>
            )}
            {isCached && <span className="text-emerald-400">Cached</span>}
          </p>
          {tokenError && (
            <p className="text-[11px] text-rose-400 mt-1 flex items-center gap-1.5">
              <AlertTriangle size={12} className="shrink-0" />
              <span>{authErrorMessage || "Google Search Console authentication error. Check gsc_token.json."} (Sync button remains enabled for retry)</span>
            </p>
          )}
          {quotaExceeded && (
            <p className="text-[11px] text-amber-400 mt-1 flex items-center gap-1.5">
              <AlertTriangle size={12} className="shrink-0" />
              <span>Google URL Inspection quota limit reached (2,000/day). Sync button remains enabled for retry once quota resets.</span>
            </p>
          )}
          {syncStatus === "no_new_urls" && (
            <p className="text-[11px] text-blue-400 mt-1 flex items-center gap-1.5">
              <Info size={12} className="shrink-0" />
              <span>All discovered URLs have already been inspected. No new URLs to inspect.</span>
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {/* Columns Dropdown Toggle Button */}
          <ColumnVisibilityMenu menu="seo-technical-audit" columns={Object.entries(COLUMN_LABELS).map(([key, label]) => ({ key: key as keyof typeof DEFAULT_VISIBLE_COLUMNS, label }))} isVisible={key => visibleColumns[key]} onToggle={key => setVisibleColumns(prev => ({ ...prev, [key]: !prev[key] }))} onReset={() => setVisibleColumns(DEFAULT_VISIBLE_COLUMNS)} onShowAll={() => setVisibleColumns(Object.fromEntries(Object.keys(COLUMN_LABELS).map(key => [key, true])) as typeof DEFAULT_VISIBLE_COLUMNS)} />

          <button
            onClick={handleDownloadCSV}
            disabled={issues.length === 0}
            className="flex items-center gap-1.5 text-xs text-dark-text3 hover:text-dark-text border border-dark-border rounded-lg px-3 py-1.5 transition-colors disabled:opacity-40"
          >
            <Download size={11} />
            Download CSV
          </button>
          <button
            onClick={() => setForceRefetch((n) => n + 1)}
            disabled={isFetching || syncCooldown.active}
            title={
              syncCooldown.active
                ? `Sync is on 24h cooldown (~${syncCooldown.remainingHours}h remaining) to preserve Google daily inspection quota`
                : quotaExceeded
                ? "Google URL Inspection daily quota reached. Button remains active to retry when quota resets."
                : "Trigger live URL inspections from Google Search Console"
            }
            className="flex items-center gap-1.5 text-xs text-dark-text3 hover:text-dark-text border border-dark-border rounded-lg px-3 py-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            aria-busy={isFetching}
          >
            <RefreshCw size={11} className={isFetching ? "animate-spin" : ""} />
            {isFetching
              ? "Syncing…"
              : syncCooldown.active
              ? `Synced (${syncCooldown.remainingHours}h)`
              : "Sync"}
          </button>
          <button
            onClick={() => syncSitemapMutation()}
            disabled={isSyncing}
            className="flex items-center gap-1.5 text-xs text-dark-text3 hover:text-dark-text border border-dark-border rounded-lg px-3 py-1.5 transition-colors disabled:opacity-40"
           aria-busy={isSyncing}>
            <RotateCcw size={11} className={isSyncing ? "animate-spin" : ""} />
            {isSyncing ? "Syncing Sitemap…" : "Sync Sitemap"}
          </button>
        </div>
      </div>

      {/* ── Category breakdown cards ────────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
        {categoryEntries
          .filter(([key]) => key !== "all")
          .map(([key, cfg]) => {
            const Icon = cfg.Icon;
            const count = summary.by_category[key] || 0;
            const isActive = activeCategory === key;
            return (
              <button
                key={key}
                onClick={() => handleFilter(setActiveCategory, isActive ? "all" : key)}
                className={`rounded-xl border p-3 text-left transition-all hover:scale-[1.02] ${
                  isActive
                    ? `${cfg.bg} ${cfg.border}`
                    : "bg-dark-bg2 border-dark-border hover:border-dark-border/80"
                }`}
              >
                <div className="flex items-center gap-1.5 mb-1.5">
                  <Icon size={12} className={cfg.color} />
                  <span className={`text-[10px] font-semibold ${isActive ? cfg.color : "text-dark-text3"}`}>
                    {cfg.label}
                  </span>
                </div>
                <div className={`text-lg font-bold ${isActive ? cfg.color : "text-dark-text"}`}>
                  {count}
                </div>
              </button>
            );
          })}
      </div>

      {/* ── Filter bar ──────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2">
        {/* URL / Issue search */}
        <div className="flex items-center gap-1.5 bg-dark-bg2 border border-dark-border rounded-lg px-2.5 py-1.5 flex-1 min-w-48">
          <Search size={11} className="text-dark-text3 shrink-0" />
          <input
            type="text"
            value={urlSearch}
            onChange={(e) => handleFilter(setUrlSearch, e.target.value)}
            placeholder="Search URL or issue…"
            className="bg-transparent text-[11px] text-dark-text2 placeholder-dark-text3 outline-none w-full"
          />
        </div>

        {/* Issue Type Dropdown Filter */}
        <div className="flex items-center gap-1.5 bg-dark-bg2 border border-dark-border rounded-lg px-2.5 py-1.5 min-w-48">
          <span className="text-[10px] text-dark-text3 font-medium uppercase tracking-wider shrink-0">Issue:</span>
          <select
            value={selectedIssueFilter}
            onChange={(e) => handleFilter(setSelectedIssueFilter, e.target.value)}
            className="bg-transparent text-[11px] text-dark-text2 outline-none cursor-pointer border-none pr-2 max-w-xs focus:ring-0"
          >
            <option value="All" className="bg-dark-bg2 text-dark-text">All Issues</option>
            {uniqueIssues.map((iss) => (
              <option key={iss} value={iss} className="bg-dark-bg2 text-dark-text">
                {iss}
              </option>
            ))}
          </select>
        </div>

        {/* Resource Type Dropdown Filter */}
        <div className="flex items-center gap-1.5 bg-dark-bg2 border border-dark-border rounded-lg px-2.5 py-1.5">
          <span className="text-[10px] text-dark-text3 font-medium uppercase tracking-wider shrink-0">Type:</span>
          <select
            value={activeResourceType}
            onChange={(e) => handleFilter(setActiveResourceType, e.target.value)}
            className="bg-transparent text-[11px] text-dark-text2 outline-none cursor-pointer border-none pr-2 focus:ring-0"
          >
            {RESOURCE_TYPES.map((rt) => (
              <option key={rt} value={rt} className="bg-dark-bg2 text-dark-text">
                {rt === "All" ? "All Types" : rt}
              </option>
            ))}
          </select>
        </div>

        {/* Severity Dropdown Filter */}
        <div className="flex items-center gap-1.5 bg-dark-bg2 border border-dark-border rounded-lg px-2.5 py-1.5">
          <span className="text-[10px] text-dark-text3 font-medium uppercase tracking-wider shrink-0">Severity:</span>
          <select
            value={activeSeverity}
            onChange={(e) => handleFilter(setActiveSeverity, e.target.value)}
            className="bg-transparent text-[11px] text-dark-text2 outline-none cursor-pointer border-none pr-2 focus:ring-0 capitalize"
          >
            {SEVERITIES.map((sev) => (
              <option key={sev} value={sev} className="bg-dark-bg2 text-dark-text capitalize">
                {sev === "All" ? "All Severities" : sev.charAt(0).toUpperCase() + sev.slice(1)}
              </option>
            ))}
          </select>
        </div>

        <span className="text-[11px] text-dark-text3 ml-auto">
          {filtered.length.toLocaleString()} URL{filtered.length !== 1 ? "s" : ""}
        </span>
      </div>

      {/* ── Issues Table ────────────────────────────────────────────────── */}
      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 gap-3 border border-dark-border rounded-xl bg-dark-bg2/30">
          <CheckCircle2 size={32} className="text-emerald-400" />
          <p className="text-sm font-semibold text-dark-text">
            {issues.length === 0 ? "No issues found" : "No URLs match your filters"}
          </p>
          <p className="text-xs text-dark-text3">
            {issues.length === 0
              ? "Your site looks clean across all checked categories."
              : "Try clearing your filters to see all URLs."}
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-dark-border overflow-hidden">
          {/* Background refresh indicator */}
          {isFetching && data && (
            <div className="flex items-center gap-2 px-4 py-2 bg-indigo-500/10 border-b border-indigo-500/20">
              <RefreshCw size={11} className="text-indigo-400" />
              <span className="text-[11px] text-indigo-300">Refreshing audit data in background…</span>
            </div>
          )}

          <div className="overflow-x-auto overflow-y-auto max-h-[560px] relative">
            <ColorableTable id="TechnicalAuditTab-1"><table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-dark-bg2 border-b-2 border-dark-border text-dark-text3">
                  {visibleColumns.type && renderSortableHeader("resource_type", "Type", "w-24")}
                  {visibleColumns.url && renderSortableHeader("url", "URL / Resource")}
                  {visibleColumns.issue && renderSortableHeader("issue", "Issues", "w-72")}
                  {visibleColumns.category && renderSortableHeader("issue_category", "Category", "w-32")}
                  {visibleColumns.severity && renderSortableHeader("severity", "Severity", "w-24")}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row, idx) => {
                  const storefrontUrl = getStorefrontUrl(row);
                  const displayUrl = getDisplayUrl(row);

                  const normPage = normalizeUrlForCompare(storefrontUrl || row.url);
                  const normUser = normalizeUrlForCompare(row.user_canonical);
                  const normGoogle = normalizeUrlForCompare(row.google_canonical);

                  const showUserCanonical = Boolean(
                    row.user_canonical && (normUser !== normPage || (normGoogle && normUser !== normGoogle))
                  );
                  const showGoogleCanonical = Boolean(
                    row.google_canonical && (normGoogle !== normPage || (normUser && normGoogle !== normUser))
                  );

                  return (
                  <tr
                    key={`${row.key}-${idx}`}
                    className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors group h-10"
                  >
                    {/* Resource Type */}
                    {visibleColumns.type && (
                      <td className="px-2 py-2 align-top">
                        <ResourceTypePill type={row.resource_type} />
                      </td>
                    )}

                    {/* URL */}
                    {visibleColumns.url && (
                      <td className="px-2 py-2 max-w-xs align-top">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="font-mono text-[11px] text-dark-text2 truncate block"
                            title={storefrontUrl}
                          >
                            {displayUrl || row.url}
                          </span>
                          {storefrontUrl && (
                            <a
                              href={storefrontUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-indigo-400 hover:text-indigo-300 inline-flex items-center shrink-0"
                              title="Open The Dress Outlet URL"
                            >
                              <ExternalLink size={10} />
                            </a>
                          )}
                        </div>
                        {/* Inline extras */}
                        {row.query && (
                          <span className="text-[10px] text-dark-text3 italic block truncate">
                            Query: "{row.query}"
                          </span>
                        )}
                        {row.days_since_crawl !== undefined && (
                          <span className="text-[10px] text-amber-400 block truncate">
                            {row.days_since_crawl} days since last crawl
                          </span>
                        )}
                        {row.coverage_state && row.coverage_state !== "Pending Inspection" && (
                          <span className="text-[10px] text-dark-text3 block truncate" title={row.coverage_state}>
                            Coverage: {row.coverage_state}
                          </span>
                        )}
                        {showUserCanonical && (
                          <span className="text-[10px] text-dark-text3 block truncate" title={row.user_canonical}>
                            Declared: {row.user_canonical}
                          </span>
                        )}
                        {showGoogleCanonical && (
                          <span className="text-[10px] text-amber-400 block truncate" title={row.google_canonical}>
                            Google uses: {row.google_canonical}
                          </span>
                        )}
                        {row.schema_message && (
                          <span className="text-[10px] text-dark-text3 italic block truncate" title={row.schema_message}>
                            {row.schema_message}
                          </span>
                        )}
                      </td>
                    )}

                    {/* Issue */}
                    {visibleColumns.issue && (
                      <td className="px-2 py-2 align-top">
                        <div className="space-y-1.5 py-0.5">
                          {row.issues.map((iss, iIdx) => {
                            const dotColor =
                              iss.severity === "critical"
                                ? "bg-red-500"
                                : iss.severity === "warning"
                                ? "bg-amber-500"
                                : "bg-sky-400";
                            return (
                              <div key={iIdx} className="flex items-start gap-1.5">
                                <span className={`w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 ${dotColor}`} />
                                <span className="text-[11px] text-dark-text font-medium leading-tight">
                                  {iss.issue}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </td>
                    )}

                    {/* Category */}
                    {visibleColumns.category && (
                      <td className="px-2 py-2 align-top">
                        <div className="flex flex-wrap gap-1">
                          {row.categories.map((cat) => (
                            <CategoryChip key={cat} category={cat} />
                          ))}
                        </div>
                      </td>
                    )}

                    {/* Severity */}
                    {visibleColumns.severity && (
                      <td className="px-2 py-2 align-top">
                        <SeverityBadge severity={row.highestSeverity} />
                      </td>
                    )}
                  </tr>
                  );
                })}
              </tbody>
            </table></ColorableTable>
          </div>

          {/* ── Pagination ───────────────────────────────────────────── */}
          <ProductTablePagination
            page={safePage}
            totalPages={totalPages}
            pageSize={PAGE_SIZE}
            totalCount={filtered.length}
            onPageChange={setCurrentPage}
            noun="URLs"
          />
        </div>
      )}

      {/* ── Footer note ──────────────────────────────────────────────────── */}
      <p className="text-[10px] text-dark-text3/60 text-center">
        Data sourced from Google Search Console URL Inspection API, Search Analytics API, and Sitemaps API.
        URL Inspection results cached for 24 hours to respect the 2,000 req/day quota.
      </p>
    </div>
  );
}
