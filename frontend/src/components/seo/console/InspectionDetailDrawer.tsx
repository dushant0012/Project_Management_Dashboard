import React, { useState, useEffect } from "react";
import {
  X, ExternalLink, CheckCircle2, AlertTriangle, XCircle,
  Copy, Download, ChevronRight, ChevronDown, Check,
  Clock, Link2, ShieldAlert, Smartphone
} from "lucide-react";

interface AuditIssue {
  resource_type: string;
  url: string;
  full_url: string;
  issue: string;
  issue_category: string;
  severity: "critical" | "warning" | "info";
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

interface InspectionDetailDrawerProps {
  issue: AuditIssue | null;
  onClose: () => void;
}

const STORE_ORIGIN = "https://www.thedressoutlet.com";

function formatDate(iso: string | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function getDaysAgo(iso: string | undefined): string {
  if (!iso) return "";
  try {
    const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    if (days < 0) return "just now";
    if (days === 0) return "today";
    return `${days}d ago`;
  } catch {
    return "";
  }
}

export default function InspectionDetailDrawer({ issue, onClose }: InspectionDetailDrawerProps) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);
  const [showRawJson, setShowRawJson] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  if (!issue) return null;

  const storefrontUrl = issue.full_url || (issue.url ? `${STORE_ORIGIN}${issue.url.startsWith("/") ? "" : "/"}${issue.url}` : "");

  const handleCopyUrl = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(storefrontUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  const handleCopyJson = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (issue.raw_inspection) {
      navigator.clipboard.writeText(JSON.stringify(issue.raw_inspection, null, 2));
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 2000);
    }
  };

  const handleDownloadJson = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!issue.raw_inspection) return;
    const blob = new Blob([JSON.stringify(issue.raw_inspection, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gsc-inspection-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Determine what actual data is present for this URL
  const hasVerdict = Boolean(issue.verdict && issue.verdict.trim() && issue.verdict !== "Not Indexed / Pending");
  const hasCoverage = Boolean(issue.coverage_state && issue.coverage_state.trim() && issue.coverage_state !== "Pending Inspection");
  const hasLastCrawl = Boolean(issue.last_crawl && issue.last_crawl.trim());
  const hasCrawlAgent = Boolean(issue.crawled_as && issue.crawled_as.trim());
  const hasRobots = Boolean(issue.robots_txt_state && issue.robots_txt_state.trim());
  const hasSitemapPresence = issue.sitemap_membership !== undefined;
  const hasReferringUrls = issue.referring_urls_count !== undefined && issue.referring_urls_count > 0;
  const hasCanonical = Boolean(issue.user_canonical || issue.google_canonical);
  const isCanonicalMatch = issue.user_canonical && issue.google_canonical && issue.user_canonical.trim() === issue.google_canonical.trim();
  const hasSchema = Boolean(issue.schema_type || issue.schema_message);
  const hasMobile = Boolean(issue.mobile_usability_verdict && issue.mobile_usability_verdict.trim());
  const hasRawJson = Boolean(issue.raw_inspection && Object.keys(issue.raw_inspection).length > 0);

  const hasAnyInspectionData = hasVerdict || hasCoverage || hasLastCrawl || hasRobots || hasCanonical || hasSchema || hasMobile || hasRawJson;

  const severityStyle = {
    critical: "bg-rose-500/10 border-rose-500/25 text-rose-400",
    warning: "bg-amber-500/10 border-amber-500/25 text-amber-400",
    info: "bg-sky-500/10 border-sky-500/25 text-sky-400",
  }[issue.severity] || "bg-sky-500/10 border-sky-500/25 text-sky-400";

  const severityDot = {
    critical: "bg-rose-500",
    warning: "bg-amber-500",
    info: "bg-sky-500",
  }[issue.severity] || "bg-sky-500";

  return (
    <div
      className="tdo-dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/20 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-3xl max-h-[85vh] bg-dark-bg border border-dark-border rounded-xl shadow-xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ── Header ─────────────────────────────────────────────────── */}
        <div className="px-5 py-3 border-b border-dark-border bg-dark-bg2/90 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-dark-text truncate font-mono">
                {issue.url}
              </span>
              <button
                onClick={handleCopyUrl}
                className="p-1 text-dark-text3 hover:text-dark-text rounded transition-colors"
                title="Copy URL"
              >
                {copiedUrl ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
              </button>
            </div>
            <p className="text-[10px] text-dark-text3 truncate mt-0.5">
              {storefrontUrl}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[10px] font-semibold capitalize ${severityStyle}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${severityDot}`} />
              {issue.severity}
            </span>

            <a
              href={storefrontUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border border-dark-border bg-dark-bg2 hover:bg-dark-bg3 text-dark-text2 hover:text-dark-text transition-colors"
            >
              <ExternalLink size={10} />
              <span>Storefront</span>
            </a>

            <button
              onClick={onClose}
              className="p-1 text-dark-text3 hover:text-dark-text rounded-md transition-colors ml-1"
              aria-label="Close"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* ── Body (Scrollable) ───────────────────────────────────────── */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">

          {/* ── Uninspected / Never Crawled State ─────────────────────── */}
          {!hasAnyInspectionData && (
            <div className="rounded-lg border border-dark-border bg-dark-bg2/30 p-3.5 flex items-center gap-2.5 text-xs text-dark-text3">
              <Clock size={13} className="shrink-0 text-dark-text3" />
              <span>This URL has not been crawled or inspected by Googlebot yet. No indexing telemetry is available.</span>
            </div>
          )}

          {/* ── Indexing Details (Only rendered if actual data exists) ── */}
          {(hasVerdict || hasCoverage || hasLastCrawl || hasRobots || hasSitemapPresence || hasReferringUrls) && (
            <div className="rounded-lg border border-dark-border bg-dark-bg2/25 p-3.5 space-y-2.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">
                Indexing & Crawl Telemetry
              </span>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                {hasVerdict && (
                  <div className="p-2.5 rounded-md border border-dark-border/60 bg-dark-bg/60">
                    <span className="text-[10px] text-dark-text3 block mb-0.5">Verdict</span>
                    <span className={`font-semibold ${
                      issue.verdict === "PASS" ? "text-emerald-400" : issue.verdict === "FAIL" ? "text-rose-400" : "text-amber-400"
                    }`}>
                      {issue.verdict}
                    </span>
                  </div>
                )}

                {hasCoverage && (
                  <div className="p-2.5 rounded-md border border-dark-border/60 bg-dark-bg/60">
                    <span className="text-[10px] text-dark-text3 block mb-0.5">Coverage State</span>
                    <span className="font-medium text-dark-text truncate block" title={issue.coverage_state}>
                      {issue.coverage_state}
                    </span>
                  </div>
                )}

                {hasLastCrawl && (
                  <div className="p-2.5 rounded-md border border-dark-border/60 bg-dark-bg/60">
                    <span className="text-[10px] text-dark-text3 block mb-0.5">Last Crawled</span>
                    <span className="font-medium text-dark-text truncate block">
                      {formatDate(issue.last_crawl)} {getDaysAgo(issue.last_crawl) && `(${getDaysAgo(issue.last_crawl)})`}
                    </span>
                  </div>
                )}

                {hasCrawlAgent && (
                  <div className="p-2.5 rounded-md border border-dark-border/60 bg-dark-bg/60">
                    <span className="text-[10px] text-dark-text3 block mb-0.5">Googlebot Agent</span>
                    <span className="font-medium text-dark-text">
                      {issue.crawled_as?.includes("MOBILE") ? "Mobile Googlebot" : "Desktop Googlebot"}
                    </span>
                  </div>
                )}

                {hasRobots && (
                  <div className="p-2.5 rounded-md border border-dark-border/60 bg-dark-bg/60">
                    <span className="text-[10px] text-dark-text3 block mb-0.5">Robots.txt</span>
                    <span className="font-medium text-emerald-400">
                      {issue.robots_txt_state}
                    </span>
                  </div>
                )}

                {hasSitemapPresence && (
                  <div className="p-2.5 rounded-md border border-dark-border/60 bg-dark-bg/60">
                    <span className="text-[10px] text-dark-text3 block mb-0.5">XML Sitemap</span>
                    <span className={`font-semibold ${issue.sitemap_membership ? "text-emerald-400" : "text-amber-400"}`}>
                      {issue.sitemap_membership ? "Included in Sitemap" : "Missing from Sitemap"}
                    </span>
                  </div>
                )}

                {hasReferringUrls && (
                  <div className="p-2.5 rounded-md border border-dark-border/60 bg-dark-bg/60">
                    <span className="text-[10px] text-dark-text3 block mb-0.5">Internal Links</span>
                    <span className="font-medium text-dark-text">
                      {issue.referring_urls_count} referring link(s)
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── Canonical URL Audit (Only shown if data exists) ───────── */}
          {hasCanonical && (
            <div className="rounded-lg border border-dark-border bg-dark-bg2/25 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3 flex items-center gap-1.5">
                  <Link2 size={11} className="text-amber-400" />
                  Canonical URLs
                </span>
                {issue.user_canonical && issue.google_canonical && (
                  <span className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                    isCanonicalMatch
                      ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-400"
                      : "bg-amber-500/10 border-amber-500/25 text-amber-400"
                  }`}>
                    {isCanonicalMatch ? "✓ Matched" : "⚠ Mismatch"}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                {issue.user_canonical && (
                  <div className="p-2.5 rounded-md border border-dark-border/60 bg-dark-bg/60">
                    <span className="text-[10px] text-dark-text3 block mb-0.5">Declared in HTML</span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-dark-text truncate flex-1">{issue.user_canonical}</span>
                      <a href={issue.user_canonical} target="_blank" rel="noopener noreferrer" className="text-indigo-400 hover:text-indigo-300">
                        <ExternalLink size={10} />
                      </a>
                    </div>
                  </div>
                )}

                {issue.google_canonical && (
                  <div className="p-2.5 rounded-md border border-dark-border/60 bg-dark-bg/60">
                    <span className="text-[10px] text-dark-text3 block mb-0.5">Selected by Google</span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-dark-text truncate flex-1">{issue.google_canonical}</span>
                      <a href={issue.google_canonical} target="_blank" rel="noopener noreferrer" className="text-indigo-400 hover:text-indigo-300">
                        <ExternalLink size={10} />
                      </a>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── Schema / Rich Results (Only shown if data exists) ─────── */}
          {hasSchema && (
            <div className="rounded-lg border border-dark-border bg-dark-bg2/25 p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3 flex items-center gap-1.5">
                  <ShieldAlert size={11} className="text-violet-400" />
                  Structured Data
                </span>
                {issue.schema_type && (
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-violet-500/10 border border-violet-500/25 text-violet-400">
                    {issue.schema_type}
                  </span>
                )}
              </div>

              {issue.schema_message && (
                <div className="p-2.5 rounded-md bg-rose-500/10 border border-rose-500/20 text-xs font-mono text-rose-300">
                  {issue.schema_message}
                </div>
              )}
            </div>
          )}

          {/* ── Mobile Usability (Only shown if data exists) ──────────── */}
          {hasMobile && (
            <div className="rounded-lg border border-dark-border bg-dark-bg2/25 p-3 flex items-center justify-between text-xs">
              <span className="text-dark-text3 flex items-center gap-1.5">
                <Smartphone size={11} className="text-sky-400" />
                Mobile Usability:
              </span>
              <span className={`font-semibold ${issue.mobile_usability_verdict === "PASS" ? "text-emerald-400" : "text-rose-400"}`}>
                {issue.mobile_usability_verdict}
              </span>
            </div>
          )}

          {/* ── Raw JSON Payload (Only shown if data exists) ──────────── */}
          {hasRawJson && (
            <div className="rounded-lg border border-dark-border bg-dark-bg2/15 overflow-hidden">
              <button
                onClick={() => setShowRawJson(!showRawJson)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-dark-bg2/30 transition-colors"
              >
                <div className="flex items-center gap-1.5">
                  {showRawJson ? <ChevronDown size={12} className="text-dark-text3" /> : <ChevronRight size={12} className="text-dark-text3" />}
                  <span className="text-[11px] font-medium text-dark-text2">
                    Raw Inspection JSON
                  </span>
                </div>
                <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                  <button
                    onClick={handleCopyJson}
                    className="flex items-center gap-1 text-[10px] text-dark-text3 hover:text-dark-text px-2 py-0.5 rounded border border-dark-border bg-dark-bg transition-colors"
                  >
                    {copiedJson ? <Check size={10} className="text-emerald-400" /> : <Copy size={10} />}
                    {copiedJson ? "Copied" : "Copy"}
                  </button>
                  <button
                    onClick={handleDownloadJson}
                    className="flex items-center gap-1 text-[10px] text-dark-text3 hover:text-dark-text px-2 py-0.5 rounded border border-dark-border bg-dark-bg transition-colors"
                  >
                    <Download size={10} />
                    Download
                  </button>
                </div>
              </button>

              {showRawJson && (
                <div className="p-3 border-t border-dark-border bg-dark-bg">
                  <pre className="max-h-60 overflow-auto font-mono text-[10px] text-dark-text2 leading-relaxed p-2.5 rounded bg-black/20 border border-dark-border/40">
                    {JSON.stringify(issue.raw_inspection, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── Footer ─────────────────────────────────────────────────── */}
        <div className="px-5 py-2.5 border-t border-dark-border bg-dark-bg2/60 flex items-center justify-between text-xs shrink-0">
          <span className="text-[10px] text-dark-text3">
            Press <kbd className="px-1 py-0.2 text-[9px] font-mono bg-dark-bg border border-dark-border rounded">Esc</kbd> to close
          </span>
          <button
            onClick={onClose}
            className="px-3 py-1 rounded-md text-xs font-medium bg-dark-bg2 hover:bg-dark-bg3 border border-dark-border text-dark-text transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}