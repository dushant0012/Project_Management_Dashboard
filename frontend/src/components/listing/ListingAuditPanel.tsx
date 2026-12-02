import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useState, useEffect, useCallback, useMemo, Fragment } from "react";
import { api } from "../../lib/api";
import { RefreshCw, FileText, ChevronDown, ChevronRight, Download, FileDown, AlertTriangle, AlertCircle, ExternalLink, CheckCircle2 } from "lucide-react";

interface Props {
  auth: { canView: (s: string) => boolean; canEdit: (s: string) => boolean };
}

export default function ListingAuditPanel({ auth }: Props) {
  const [qualData, setQualData] = useState<any>(null);
  const [qualLoading, setQualLoading] = useState(false);
  const [qualRunning, setQualRunning] = useState(false);
  const [qualError, setQualError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [selectedVendor, setSelectedVendor] = useState<string>("all");
  const [selectedIssueType, setSelectedIssueType] = useState<string>("all");
  const [expandedStyle, setExpandedStyle] = useState<string | null>(null);
  const [csvDownloading, setCsvDownloading] = useState(false);
  const [pdfDownloading, setPdfDownloading] = useState(false);
  const [excelDownloading, setExcelDownloading] = useState(false);

  const PAGE = 25;

  const loadQual = useCallback(async () => {
    try {
      setQualLoading(true);
      const data = await api.getListingAuditResults("listing_quality", 30, 1);
      const latest = data.results?.[0] ?? null;
      setQualData(latest);
    } catch (e: any) {
      setQualError(e.message);
    } finally {
      setQualLoading(false);
    }
  }, []);

  useEffect(() => {
    loadQual();
  }, [loadQual]);

  async function handleRunQual() {
    setQualRunning(true);
    setQualError(null);
    try {
      await api.runListingAudit("listing_quality", 30);
      await loadQual();
    } catch (e: any) {
      setQualError(e.message);
    } finally {
      setQualRunning(false);
    }
  }

  async function handleCsvDownload() {
    setCsvDownloading(true);
    try {
      let url = "/api/listing/audit/listing-quality/csv";
      const params = new URLSearchParams();
      if (selectedVendor !== "all") params.set("vendor", selectedVendor);
      if (selectedIssueType !== "all") params.set("issue_type", selectedIssueType);
      if (params.toString()) url += "?" + params.toString();

      const token = localStorage.getItem("tdo_token") || "";
      const resp = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error("Export failed");
      const blob = await resp.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `listing_audit_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e: any) {
      setQualError("CSV export failed: " + e.message);
    } finally {
      setCsvDownloading(false);
    }
  }

  async function handlePdfDownload() {
    setPdfDownloading(true);
    try {
      const token = localStorage.getItem("tdo_token") || "";
      const resp = await fetch("/api/listing/audit/listing-quality/pdf", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error("PDF export failed");
      const blob = await resp.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `listing_quality_audit_${new Date().toISOString().slice(0, 10)}.pdf`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e: any) {
      setQualError("PDF export failed: " + e.message);
    } finally {
      setPdfDownloading(false);
    }
  }

  async function handleExcelDownload() {
    setExcelDownloading(true);
    try {
      let url = "/api/listing/audit/listing-quality/excel";
      const params = new URLSearchParams();
      if (selectedVendor !== "all") params.set("vendor", selectedVendor);
      if (params.toString()) url += "?" + params.toString();

      const token = localStorage.getItem("tdo_token") || "";
      const resp = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error("Export failed");
      const blob = await resp.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `listing_audit_${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e: any) {
      setQualError("Excel export failed: " + e.message);
    } finally {
      setExcelDownloading(false);
    }
  }

  // Filter flagged items for copy, meta, and duplicate issues (already filtered in the backend)
  const copyFlagged = useMemo(() => {
    if (!qualData || !qualData.flagged_items) return [];
    return qualData.flagged_items
      .map((f: any) => {
        let issuesList = f.issues ?? [];
        if (f.issue === "no_description" && issuesList.length === 0) {
          issuesList = ["Product description is missing"];
        }
        return {
          ...f,
          copyIssues: issuesList
        };
      })
      .filter((f: any) => f.copyIssues.length > 0);
  }, [qualData]);

  // Extract unique vendors for filter dropdown
  const uniqueVendors = useMemo(() => {
    const vendors = new Set<string>();
    copyFlagged.forEach((item: any) => {
      if (item.vendor) vendors.add(item.vendor);
    });
    return ["all", ...Array.from(vendors).sort()];
  }, [copyFlagged]);

  const issueTypes = [
    { value: "all", label: "All Issue Types" },
    { value: "missing_desc", label: "Missing / Thin Description" },
    { value: "missing_meta", label: "Missing Meta Description" },
    { value: "meta_length", label: "Meta Too Long / Short" },
    { value: "copy_paste", label: "Copy-Pasted Meta" },
    { value: "missing_features", label: "Missing Key Features" },
    { value: "missing_occasions", label: "Missing Occasions" },
    { value: "missing_details", label: "Missing Details / Specs Table" },
    { value: "missing_colors", label: "Missing Colors" },
    { value: "missing_care", label: "Missing Care & Handling" },
    { value: "typos", label: "Typos / Spelling Errors" },
    { value: "duplicate_style", label: "Duplicate Style Listings" },
  ];

  // Apply drop-down filtering logic
  const filteredFlagged = useMemo(() => {
    return copyFlagged.filter((item: any) => {
      // 1. Vendor filter
      if (selectedVendor !== "all" && item.vendor !== selectedVendor) {
        return false;
      }

      // 2. Issue type filter
      if (selectedIssueType !== "all") {
        const issuesText = (item.copyIssues ?? []).join(" ").toLowerCase();
        const mainIssue = (item.issue ?? "").toLowerCase();

        switch (selectedIssueType) {
          case "missing_desc":
            return !item.description || issuesText.includes("thin") || mainIssue === "no_description";
          case "missing_meta":
            return !item.meta_description || issuesText.includes("missing for search engine");
          case "meta_length":
            return issuesText.includes("too long") || issuesText.includes("too short");
          case "copy_paste":
            return issuesText.includes("copy-pasted") || issuesText.includes("copy-paste");
          case "missing_features":
            return issuesText.includes("key features");
          case "missing_occasions":
            return issuesText.includes("occasion");
          case "missing_details":
            return issuesText.includes("specification table") || issuesText.includes("key details");
          case "missing_colors":
            return issuesText.includes("colors") || issuesText.includes("colours");
          case "missing_care":
            return issuesText.includes("care & handling") || issuesText.includes("care and handling");
          case "typos":
            return issuesText.includes("typos");
          case "duplicate_style":
            return issuesText.includes("duplicate style");
          default:
            return true;
        }
      }

      return true;
    });
  }, [copyFlagged, selectedVendor, selectedIssueType]);

  const pagedItems = useMemo(() => {
    return filteredFlagged.slice(page * PAGE, (page + 1) * PAGE);
  }, [filteredFlagged, page]);

  const totalPages = Math.ceil(filteredFlagged.length / PAGE);

  useEffect(() => {
    setPage(0);
  }, [selectedVendor, selectedIssueType]);

  if (qualLoading && !qualData) {
    return <PageLoadingBoundary compact loading={!!(qualLoading && !qualData)} skeleton={(
      <div className="flex items-center justify-center h-64">
        <BodySkeleton name="Listing Audit Panel" kind="table" labels={["Style","Vendor","Product Desc","Meta Desc","AI Audit Issues"]} rows={4} />
      </div>
    )}>{null}</PageLoadingBoundary>;
  }

  return <PageLoadingBoundary compact loading={!!(qualLoading && !qualData)} skeleton={(
      <div className="flex items-center justify-center h-64">
        <BodySkeleton name="Listing Audit Panel" kind="table" labels={["Style","Vendor","Product Desc","Meta Desc","AI Audit Issues"]} rows={4} />
      </div>
    )}>{(
    <div className="w-full max-w-full min-w-0 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold">Listing AI Audit — Product Copy & Meta Descriptions</h2>

        </div>
        <div className="flex items-center gap-2">
          {qualData && (
            <>
              <button
                id="listing-audit-export-pdf"
                onClick={handlePdfDownload}
                disabled={pdfDownloading}
                title="Download PDF audit report"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/10 text-rose-300 border border-rose-500/30 hover:bg-rose-500/20 text-xs disabled:opacity-50 transition-colors"
               aria-busy={pdfDownloading}>
                {<FileDown size={11} />}
                {pdfDownloading ? "Generating..." : "PDF Report"}
              {pdfDownloading && <span className="sr-only">Working…</span>}</button>
              <button
                id="listing-audit-export-excel"
                onClick={handleExcelDownload}
                disabled={excelDownloading}
                title="Export quality report workbook with separate sheets for each issue category, duplicates, and drafts"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/20 text-xs disabled:opacity-50 transition-colors"
               aria-busy={excelDownloading}>
                {<Download size={11} />}
                {"Export Excel Sheet"}
              {excelDownloading && <span className="sr-only">Working…</span>}</button>
            </>
          )}
          <button
            onClick={handleRunQual}
            disabled={qualRunning}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-500/10 text-violet-300 border border-violet-500/30 hover:bg-violet-500/20 text-xs disabled:opacity-50"
           aria-busy={qualRunning}>
            <RefreshCw size={11} />
            {qualRunning ? "Running..." : qualData ? "Refresh" : "Run Audit"}
          </button>
        </div>
      </div>

      {qualError && (
        <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-400">
          {qualError}
        </div>
      )}

      {!qualData && !qualLoading && (
        <div className="card text-center py-8">
          <FileText size={24} className="text-dark-text3 mx-auto mb-2" />
          <p className="text-xs text-dark-text3">No data yet. Click "Run Audit" to analyze listing copy quality.</p>
        </div>
      )}

      {qualData && (
        <>
          {/* KPI Dashboard */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 mb-5">
            <div className="card py-3 px-3.5 flex flex-col justify-between border-t-2 border-indigo-500 bg-dark-bg2/40">
              <span className="text-[9px] text-dark-text3 uppercase tracking-wider font-semibold">Active Products Audited</span>
              <span className="text-xl font-extrabold text-dark-text mt-1">{(qualData.impact_metrics?.total_products_audited ?? 0).toLocaleString()}</span>
              <span className="text-[8px] text-dark-text3 mt-0.5">added since Jan 2023</span>
            </div>
            <div className="card py-3 px-3.5 flex flex-col justify-between border-t-2 border-rose-500 bg-dark-bg2/40">
              <span className="text-[9px] text-dark-text3 uppercase tracking-wider font-semibold">Flagged Copy Gaps</span>
              <span className="text-xl font-extrabold text-rose-400 mt-1">
                {(qualData.impact_metrics?.copy_flagged_count ?? copyFlagged.length).toLocaleString()}
              </span>
              <span className="text-[8px] text-dark-text3 mt-0.5">products with copy/meta issues</span>
            </div>
            <div className="card py-3 px-3.5 flex flex-col justify-between border-t-2 border-amber-500 bg-dark-bg2/40">
              <span className="text-[9px] text-dark-text3 uppercase tracking-wider font-semibold">Missing Meta Description</span>
              <span className="text-xl font-extrabold text-amber-400 mt-1">{(qualData.impact_metrics?.missing_meta_description_count ?? 0).toLocaleString()}</span>
              <span className="text-[8px] text-dark-text3 mt-0.5">across catalog</span>
            </div>
            <div className="card py-3 px-3.5 flex flex-col justify-between border-t-2 border-amber-500 bg-dark-bg2/40">
              <span className="text-[9px] text-dark-text3 uppercase tracking-wider font-semibold">Meta Length Issues</span>
              <span className="text-xl font-extrabold text-amber-400 mt-1">
                {((qualData.impact_metrics?.meta_too_long_count ?? 0) + (qualData.impact_metrics?.meta_too_short_count ?? 0)).toLocaleString()}
              </span>
              <span className="text-[8px] text-dark-text3 mt-0.5">truncated / short meta</span>
            </div>
            <div className="card py-3 px-3.5 flex flex-col justify-between border-t-2 border-violet-500 bg-dark-bg2/40">
              <span className="text-[9px] text-dark-text3 uppercase tracking-wider font-semibold">Lazy Copy-Paste</span>
              <span className="text-xl font-extrabold text-violet-400 mt-1">{(qualData.impact_metrics?.lazy_copy_paste_count ?? 0).toLocaleString()}</span>
              <span className="text-[8px] text-dark-text3 mt-0.5">copied from description</span>
            </div>
            <div className="card py-3 px-3.5 flex flex-col justify-between border-t-2 border-sky-500 bg-dark-bg2/40">
              <span className="text-[9px] text-dark-text3 uppercase tracking-wider font-semibold">Total Drafts (Overall)</span>
              <span className="text-xl font-extrabold text-sky-400 mt-1">{(qualData.impact_metrics?.total_draft_count ?? 0).toLocaleString()}</span>
              <span className="text-[8px] text-dark-text3 mt-0.5">Drafts since 2023: {(qualData.impact_metrics?.draft_count_since_2023 ?? 0).toLocaleString()}</span>
            </div>
            <div className="card py-3 px-3.5 flex flex-col justify-between border-t-2 border-red-500 bg-dark-bg2/40">
              <span className="text-[9px] text-dark-text3 uppercase tracking-wider font-semibold">Duplicate Listings</span>
              <span className="text-xl font-extrabold text-red-400 mt-1">{(qualData.impact_metrics?.duplicate_products_count ?? 0).toLocaleString()}</span>
              <span className="text-[8px] text-dark-text3 mt-0.5">Identical style numbers</span>
            </div>
            <div className="card py-3 px-3.5 flex flex-col justify-between border-t-2 border-fuchsia-500 bg-dark-bg2/40">
              <span className="text-[9px] text-dark-text3 uppercase tracking-wider font-semibold">Most Drafts Vendor</span>
              <span className="text-xs font-bold text-fuchsia-400 mt-1 truncate" title={qualData.impact_metrics?.most_draft_vendor ?? "None"}>
                {qualData.impact_metrics?.most_draft_vendor ?? "None"}
              </span>
              <span className="text-[8px] text-dark-text3 mt-0.5">{(qualData.impact_metrics?.most_draft_vendor_count ?? 0).toLocaleString()} drafts</span>
            </div>
          </div>

          {/* Detailed Flagged Listings Table */}
          {copyFlagged.length > 0 ? (
            <div className="card border-dark-border/60 p-4 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-dark-border/40">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-dark-text text-xs">
                    Detailed Flagged Listings
                  </span>
                  <span className="text-[10px] bg-rose-500/10 text-rose-300 px-2 py-0.5 rounded-full font-semibold border border-rose-500/20 ml-2">
                    {(qualData.impact_metrics?.copy_flagged_count ?? copyFlagged.length).toLocaleString()} products need review
                  </span>
                  {(qualData.impact_metrics?.copy_flagged_count ?? 0) > copyFlagged.length && (
                    <span className="text-[9px] text-dark-text3 ml-1">(showing top {copyFlagged.length.toLocaleString()} by priority)</span>
                  )}
                </div>
              </div>

              <div className="space-y-4">
                {/* Filter + Export toolbar */}
                <div className="flex flex-wrap items-end gap-3 mb-4 bg-dark-bg3/30 p-2.5 rounded-lg border border-dark-border/40">
                  <div className="flex flex-col gap-1">
                    <span className="text-[8px] text-dark-text3 uppercase font-bold tracking-wider">Filter by Vendor</span>
                    <select
                      value={selectedVendor}
                      onChange={(e) => setSelectedVendor(e.target.value)}
                      className="bg-dark-bg2 border border-dark-border text-dark-text2 text-[10px] rounded px-2.5 py-1 focus:outline-none focus:border-violet-500 min-w-[150px] cursor-pointer"
                    >
                      {uniqueVendors.map((v) => (
                        <option key={v} value={v}>
                          {v === "all" ? "All Vendors" : v}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <span className="text-[8px] text-dark-text3 uppercase font-bold tracking-wider">Filter by Issue Type</span>
                    <select
                      value={selectedIssueType}
                      onChange={(e) => setSelectedIssueType(e.target.value)}
                      className="bg-dark-bg2 border border-dark-border text-dark-text2 text-[10px] rounded px-2.5 py-1 focus:outline-none focus:border-violet-500 min-w-[200px] cursor-pointer"
                    >
                      {issueTypes.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Spacer */}
                  <div className="flex-1" />
                </div>

                {filteredFlagged.length > 0 ? (
                  <div className="overflow-x-auto">
                    <ColorableTable id="ListingAuditPanel-1"><table className="w-full text-xs border-separate" style={{ borderSpacing: "0 4px" }}>
                      <thead>
                        <tr className="text-dark-text3 border-b-2 border-dark-border">
                          <th className="text-left pb-2 px-2 font-semibold w-32">Style</th>
                          <th className="text-left pb-2 px-2 font-semibold w-44">Vendor</th>
                          <th className="text-left pb-2 px-2 font-semibold w-36">Product Desc</th>
                          <th className="text-left pb-2 px-2 font-semibold w-36">Meta Desc</th>
                          <th className="text-left pb-2 px-2 font-semibold">AI Audit Issues</th>
                          <th className="w-12 pb-2 px-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {pagedItems.map((f: any, i: number) => {
                          const isExpanded = expandedStyle === f.style;
                          return (
                            <Fragment key={f.style ?? i}>
                              {/* Main Row */}
                              <tr
                                className={`border-b border-dark-border/50 transition-all cursor-pointer group ${isExpanded ? "bg-indigo-500/[0.04]" : "hover:bg-dark-bg3/50"
                                  } h-10`}
                                onClick={() => setExpandedStyle(isExpanded ? null : f.style)}
                              >
                                <td className="py-2 px-2 font-mono text-indigo-300 text-[10px] align-middle">{f.style}</td>
                                <td className="py-2 px-2 text-dark-text3 max-w-[120px] truncate align-middle">{f.vendor}</td>
                                <td className="py-2 px-2 text-dark-text2 text-[10px] align-middle">
                                  {f.description ? (
                                    <span className="text-dark-text2 font-medium">
                                      {f.description_words ?? 0} words
                                    </span>
                                  ) : (
                                    <span className="text-rose-400/90 italic font-medium flex items-center gap-1">
                                      <AlertTriangle size={10} className="text-rose-400 shrink-0" /> Missing
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-2 text-dark-text2 text-[10px] align-middle">
                                  {f.meta_description ? (
                                    <span className="text-dark-text2 font-medium">
                                      {f.meta_description.length} chars
                                    </span>
                                  ) : (
                                    <span className="text-rose-400/90 italic font-medium flex items-center gap-1">
                                      <AlertTriangle size={10} className="text-rose-400 shrink-0" /> Missing
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-2 text-dark-text3 text-[10px] align-middle">
                                  <div className="flex flex-wrap gap-1 max-w-xl">
                                    {f.copyIssues.map((issue: string, idx: number) => {
                                      let badgeColor = "bg-dark-bg3 text-dark-text3 border-dark-border";
                                      if (issue.includes("missing") || issue.includes("thin")) {
                                        badgeColor = "bg-rose-500/10 text-rose-300 border-rose-500/20";
                                      } else if (issue.includes("copy-pasted") || issue.includes("too short") || issue.includes("too long")) {
                                        badgeColor = "bg-amber-500/10 text-amber-300 border-amber-500/20";
                                      } else if (issue.includes("manual")) {
                                        badgeColor = "bg-indigo-500/10 text-indigo-300 border-indigo-500/20";
                                      }
                                      return (
                                        <span key={idx} className={`px-1.5 py-0.5 rounded text-[8px] border font-medium ${badgeColor}`}>
                                          {issue}
                                        </span>
                                      );
                                    })}
                                  </div>
                                </td>
                                <td className="py-2 px-2 text-right align-middle rounded-r-xl">
                                  <ChevronDown
                                    size={14}
                                    className={`transition-transform duration-300 text-dark-text3 group-hover:text-dark-text2 ${isExpanded ? "rotate-180 text-indigo-400" : ""
                                      }`}
                                  />
                                </td>
                              </tr>

                              {/* Expanded Row Detail */}
                              {isExpanded && (
                                <tr>
                                  <td colSpan={6} className="p-0 bg-transparent">
                                    <div className="bg-dark-bg2/80 backdrop-blur-md px-5 py-5 border border-dark-border/50 rounded-2xl my-2 space-y-4 shadow-inner text-left">

                                      {/* Header inside row */}
                                      <div className="flex items-center justify-between pb-2.5 border-b border-dark-border/40">
                                        <div className="flex items-center gap-2">
                                          <span className="px-2 py-0.5 rounded-lg text-[9px] font-bold uppercase tracking-wider border bg-rose-500/10 text-rose-300 border-rose-500/25">
                                            Copy Gaps Detected
                                          </span>
                                          <h4 className="text-xs font-extrabold text-dark-text">
                                            Style: <span className="font-mono text-indigo-300">{f.style}</span>
                                          </h4>
                                          {f.vendor && (
                                            <span className="text-[10px] text-dark-text3">· Vendor: {f.vendor}</span>
                                          )}
                                        </div>
                                        <span className="text-[9px] text-dark-text3 font-mono bg-dark-bg3 px-2 py-0.5 rounded border border-dark-border/40">
                                          Listing Audit Details
                                        </span>
                                      </div>

                                      {/* Two-column layout for details */}
                                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                                        {/* Product Description */}
                                        <div className="bg-dark-bg3/25 border border-dark-border/50 rounded-xl p-4 space-y-2">
                                          <h5 className="text-[10px] font-extrabold uppercase tracking-widest text-indigo-400 flex items-center gap-1">
                                            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 shrink-0" />
                                            Product Description
                                            {f.description_words !== undefined && (
                                              <span className="text-dark-text3 font-normal font-mono text-[9px] ml-1">({f.description_words} words)</span>
                                            )}
                                          </h5>

                                          {f.description ? (
                                            <div
                                              className="text-[10.5px] text-dark-text2 bg-dark-bg3/40 border border-dark-border/40 rounded-lg p-3 max-h-40 overflow-y-auto whitespace-pre-wrap break-words leading-relaxed scrollbar-thin text-left"
                                            >
                                              {f.description.replace(/<[^>]*>/g, "\n").trim()}
                                            </div>
                                          ) : (
                                            <div className="text-[11px] text-rose-400 italic font-medium py-3 text-center bg-rose-500/5 border border-rose-500/10 rounded-lg">
                                              Product description is missing completely!
                                            </div>
                                          )}
                                        </div>

                                        {/* Meta Description */}
                                        <div className="bg-dark-bg3/25 border border-dark-border/50 rounded-xl p-4 space-y-2">
                                          <h5 className="text-[10px] font-extrabold uppercase tracking-widest text-indigo-400 flex items-center gap-1">
                                            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 shrink-0" />
                                            Meta Description
                                            {f.meta_description && (
                                              <span className="text-dark-text3 font-normal font-mono text-[9px] ml-1">({f.meta_description.length} chars)</span>
                                            )}
                                          </h5>

                                          {f.meta_description ? (
                                            <div className="text-[10.5px] text-dark-text2 bg-dark-bg3/40 border border-dark-border/40 rounded-lg p-3 max-h-40 overflow-y-auto whitespace-pre-wrap break-words leading-relaxed scrollbar-thin text-left">
                                              {f.meta_description}
                                            </div>
                                          ) : (
                                            <div className="text-[11px] text-rose-400 italic font-medium py-3 text-center bg-rose-500/5 border border-rose-500/10 rounded-lg">
                                              Search engine meta description is missing!
                                            </div>
                                          )}
                                        </div>
                                      </div>

                                      {/* AI Audit Findings */}
                                      <div className="space-y-2 pt-2">
                                        <h4 className="text-[9px] font-extrabold uppercase tracking-wider text-dark-text3 text-left">
                                          AI Audit Findings & Issues
                                        </h4>
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                          {f.copyIssues.map((issue: string, idx: number) => {
                                            let isCritical = issue.includes("missing") || issue.includes("thin");
                                            let isWarning = issue.includes("copy-pasted") || issue.includes("too short") || issue.includes("too long");
                                            let cardBg = isCritical ? "bg-rose-500/[0.02] border-rose-500/20" : isWarning ? "bg-amber-500/[0.02] border-amber-500/20" : "bg-indigo-500/[0.02] border-indigo-500/20";
                                            let accentColor = isCritical ? "#f43f5e" : isWarning ? "#f59e0b" : "#3b82f6";
                                            let badgeText = isCritical ? "Critical" : isWarning ? "Warning" : "Info";
                                            let badgeColor = isCritical ? "badge-err" : isWarning ? "badge-warn" : "badge-ok";

                                            return (
                                              <div
                                                key={idx}
                                                className={`rounded-xl p-3 border ${cardBg} text-left`}
                                                style={{ borderLeftColor: accentColor, borderLeftWidth: 3 }}
                                              >
                                                <div className="flex items-start gap-2.5">
                                                  <div className="flex-1 min-w-0 space-y-1">
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                      <span className="text-[10px] font-bold text-dark-text">
                                                        Audit Check
                                                      </span>
                                                      <span className={badgeColor}>{badgeText}</span>
                                                    </div>
                                                    <p className="text-[10.5px] text-dark-text2 leading-relaxed">{issue}</p>
                                                  </div>
                                                </div>
                                              </div>
                                            );
                                          })}
                                        </div>
                                      </div>

                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table></ColorableTable>
                  </div>
                ) : (
                  <div className="text-center py-6">
                    <p className="text-xs text-dark-text3">No products match your selected filters.</p>
                  </div>
                )}
                {totalPages > 1 && (
                  <div className="flex items-center justify-between mt-2 pt-2 border-t border-dark-border/40">
                    <button
                      onClick={() => setPage(p => Math.max(0, p - 1))}
                      disabled={page === 0}
                      className="tdo-pager-btn"
                    >
                      Prev
                    </button>
                    <span className="text-[10px] text-dark-text3">
                      {page + 1} / {totalPages}
                    </span>
                    <button
                      onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                      disabled={page === totalPages - 1}
                      className="tdo-pager-btn"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="card text-center py-8">
              <FileText size={24} className="text-dark-text3 mx-auto mb-2" />
              <p className="text-xs text-dark-text3">No product or meta description issues found in the audit results!</p>
            </div>
          )}
        </>
      )}
    </div>
  )}</PageLoadingBoundary>;
}
