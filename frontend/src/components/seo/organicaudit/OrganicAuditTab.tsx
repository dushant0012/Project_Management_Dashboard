import { ColumnVisibilityMenu } from "../../table/ColumnVisibilityMenu";

import ColorableTable from "../../table/ColorableTable";
import BodySkeleton from "../../loading/BodySkeleton";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import React, { createContext, useContext, useState, useMemo, useEffect } from "react";
import { ExternalLink, CheckCircle2, Search, ChevronDown, ChevronRight, ChevronLeft, ClipboardList, ArrowUpDown, ArrowDown, ArrowUp, AlertCircle } from "lucide-react";
import { useGetOrganicAuditQuery, useGetGSCPagesQuery } from "../../../store/seoApi";
import TechnicalAuditTab from "../console/TechnicalAuditTab";
import { useUserPreferenceState } from "../../../hooks/useUserPreferenceState";

type AssignTaskHandler = (name: string, value: string, desc?: string) => void;

/** Per-person access from Settings → Access Control → Configure (SEO). Defaults keep other callers unchanged. */
export type OrganicAuditAccess = { technicalAudit: boolean; pageReports: boolean; errors404: boolean; imagePreview: boolean };
const FULL_ACCESS: OrganicAuditAccess = { technicalAudit: true, pageReports: true, errors404: true, imagePreview: true };
const ImagePreviewAllowed = createContext(true);

interface Props {
  startDate: string;
  endDate: string;
  onAssignTask?: AssignTaskHandler;
  access?: OrganicAuditAccess;
}

// == helpers ==
function fmtUrl(url: string, max = 35) {
  return url.length > max ? url.slice(0, max - 1) + "..." : url;
}

function PageLink({ url, max = 35 }: { url: string; max?: number }) {
  const href = url.startsWith("http") ? url : `https://www.thedressoutlet.com${url}`;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer"
      className="text-dark-accent hover:text-indigo-300 inline-flex items-center gap-1 truncate text-[10.5px] font-mono transition-colors max-w-[180px] sm:max-w-[240px] md:max-w-[300px]"
      title={url}
    >
      {fmtUrl(url, max)} <ExternalLink size={8} className="shrink-0 opacity-60" />
    </a>
  );
}

function AssignTaskButton({ onClick, compact = false }: { onClick: () => void; compact?: boolean }) {
  return (
    <button
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      className={compact
        ? "shrink-0 p-1 rounded text-emerald-400 hover:bg-emerald-500/15 transition-colors"
        : "shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 text-[9.5px] text-emerald-400 hover:bg-emerald-500/20 transition-colors font-semibold"
      }
      title="Assign this organic audit item as a work order"
    >
      <ClipboardList size={compact ? 11 : 10} />
      {!compact && "Assign Task"}
    </button>
  );
}

function pageIssueDescription(page: any, startDate: string, endDate: string, customIssues?: any[]) {
  const issuesList = customIssues ?? page.issues ?? [];
  const issues = issuesList
    .map((iss: any) => `- ${iss.label}: ${iss.detail}\n  Fix: ${iss.fix}`)
    .join("\n");

  return [
    "Organic Audit page issue review.",
    `Date range: ${startDate} to ${endDate}`,
    `URL: ${page.url}`,
    `Sessions: ${page.sessions?.toLocaleString?.() ?? page.sessions ?? 0}`,
    `Issue count: ${issuesList.length}`,
    page.has_critical ? "Priority context: page has critical organic SEO issues." : "",
    issues ? `Issues:\n${issues}` : "",
  ].filter(Boolean).join("\n");
}

// == empty state ==
function Empty({ text = "No issues found" }: { text?: string }) {
  return (
    <div className="flex items-center justify-center py-8 text-xs text-dark-text3">
      <CheckCircle2 size={14} className="text-emerald-400 mr-1.5" /> {text}
    </div>
  );
}

// == Product image with hover zoom + click lightbox ==
function ProductImage({ src, alt }: { src: string | null | undefined; alt: string }) {
  const [lightbox, setLightbox] = useState(false);
  const canPreview = useContext(ImagePreviewAllowed);

  if (!src) return null;

  return (
    <>
      <div className="relative group shrink-0">
        <img
          src={src}
          alt={alt}
          onClick={(e) => { e.stopPropagation(); if (canPreview) setLightbox(true); }}
          className="w-8 h-8 rounded-md object-cover border border-dark-border/50 cursor-zoom-in
                     transition-transform duration-200 group-hover:scale-110 group-hover:shadow-lg
                     group-hover:shadow-black/40 group-hover:z-10 group-hover:relative"
          onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
        />
        <div className="absolute left-10 top-0 z-50 hidden group-hover:block pointer-events-none">
          <div className="bg-dark-bg2 border border-dark-border rounded-xl p-1.5 shadow-2xl shadow-black/60">
            <img
              src={src}
              alt={alt}
              className="w-32 h-32 rounded-lg object-cover"
            />
          </div>
        </div>
      </div>

      {lightbox && (
        <div
          className="fixed inset-0 z-[9999] bg-black/80 backdrop-blur-sm flex items-center justify-center"
          onClick={() => setLightbox(false)}
        >
          <div className="relative max-w-lg max-h-[80vh] p-2">
            <img
              src={src}
              alt={alt}
              className="max-w-full max-h-[75vh] rounded-2xl object-contain shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
            <p className="text-[10px] text-dark-text3 text-center mt-2 truncate max-w-xs mx-auto">{alt}</p>
            <p className="text-[9px] text-dark-text3 text-center">Click anywhere to close</p>
          </div>
        </div>
      )}
    </>
  );
}

// == Reusable Table Pagination Component ==
interface TablePaginationProps {
  currentPage: number;
  totalPages: number;
  pageSize: number;
  totalCount: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

function TablePagination({
  currentPage,
  totalPages,
  pageSize,
  totalCount,
  onPageChange,
  onPageSizeChange
}: TablePaginationProps) {
  return (
    <div className="flex items-center justify-between mt-4 pt-3 border-t border-dark-border/40 text-xs">
      <span className="text-dark-text3">
        Showing {Math.min((currentPage - 1) * pageSize + 1, totalCount)} to{" "}
        {Math.min(currentPage * pageSize, totalCount)} of {totalCount} entries
      </span>
      
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-1">
          <span className="text-dark-text3 text-[10.5px]">Rows per page:</span>
          <select
            value={pageSize}
            onChange={(e) => {
              onPageSizeChange(Number(e.target.value));
              onPageChange(1);
            }}
            className="bg-dark-bg3 border border-dark-border text-xs text-dark-text rounded px-1.5 py-0.5 outline-none cursor-pointer"
          >
            <option value={10}>10</option>
            <option value={15}>15</option>
            <option value={25}>25</option>
            <option value={50}>50</option>
          </select>
        </div>
        
        <div className="flex items-center gap-1 bg-dark-bg3 border border-dark-border p-0.5 rounded-lg">
          <button
            disabled={currentPage === 1}
            onClick={() => onPageChange(Math.max(currentPage - 1, 1))}
            className="tdo-pager-btn"
          >
            <ChevronLeft size={14} />
          </button>
          <span className="px-2 text-dark-text3 font-semibold">{currentPage} / {totalPages}</span>
          <button
            disabled={currentPage === totalPages}
            onClick={() => onPageChange(Math.min(currentPage + 1, totalPages))}
            className="tdo-pager-btn"
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

// == Excel Export Helper ==
function downloadUrl(path: string, filename: string, setExporting?: (v: boolean) => void) {
  if (setExporting) setExporting(true);
  const token = localStorage.getItem("tdo_token");
  fetch(path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
    .then((res) => {
      if (!res.ok) throw new Error("Export failed");
      return res.blob();
    })
    .then((blob) => {
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(href);
    })
    .catch((err) => {
      console.error(err);
      alert("Export failed: " + (err instanceof Error ? err.message : String(err)));
    })
    .finally(() => {
      if (setExporting) setExporting(false);
    });
}

// == 404 Errors Table ==
function FourOhFourTable({ pages, startDate, endDate, onAssignTask }: {
  pages: any[];
  startDate: string;
  endDate: string;
  onAssignTask?: AssignTaskHandler;
}) {
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useUserPreferenceState("seo.organic.pageSize", 15);
  const [sortField, setSortField] = useUserPreferenceState<string>("seo.organic.sortField", "sessions");
  const [sortDirection, setSortDirection] = useUserPreferenceState<"asc" | "desc">("seo.organic.sortDirection", "desc");
  const [expanded, setExpanded] = useState<string | null>(null);

  // Filter strictly for 404 issues
  const filtered = useMemo(() => {
    return (pages ?? []).filter(p => p.issues?.some((i: any) => i.type === "404"));
  }, [pages]);

  const sorted = useMemo(() => {
    const arr = [...filtered];
    return arr.sort((a, b) => {
      let aVal: any = a[sortField] ?? 0;
      let bVal: any = b[sortField] ?? 0;

      if (sortField === "url") {
        aVal = a.url || "";
        bVal = b.url || "";
      }

      if (typeof aVal === "string" && typeof bVal === "string") {
        return sortDirection === "asc" ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
      }
      return sortDirection === "asc"
        ? (aVal > bVal ? 1 : aVal < bVal ? -1 : 0)
        : (bVal > aVal ? 1 : bVal < aVal ? -1 : 0);
    });
  }, [filtered, sortField, sortDirection]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filtered.length]);

  const paginated = useMemo(() => {
    return sorted.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  }, [sorted, currentPage, pageSize]);

  const totalPages = Math.ceil(sorted.length / pageSize) || 1;

  const renderHeader = (field: string, label: string, align: "left" | "right" | "center" = "left") => {
    const active = sortField === field;
    const isDesc = sortDirection === "desc";
    const justify = align === "right" ? "justify-end text-right w-full" : align === "center" ? "justify-center text-center w-full" : "justify-start text-left";
    const widthClass = align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";
    return (
      <th
        className={`px-2 py-2.5 cursor-pointer select-none group ${widthClass} text-[10px] font-semibold text-dark-text3 uppercase tracking-wider`}
        onClick={() => {
          if (sortField === field) {
            setSortDirection(sortDirection === "asc" ? "desc" : "asc");
          } else {
            setSortField(field);
            setSortDirection("desc");
          }
          setCurrentPage(1);
        }}
      >
        <span className={`inline-flex items-center gap-1 transition-colors ${justify} ${active ? "text-indigo-400 font-bold" : "text-dark-text3 hover:text-dark-text2"}`}>
          {label}
          {active ? (
            isDesc ? <ArrowDown size={10} className="shrink-0" /> : <ArrowUp size={10} className="shrink-0" />
          ) : (
            <ArrowUpDown size={10} className="opacity-20 group-hover:opacity-60 transition-opacity shrink-0" />
          )}
        </span>
      </th>
    );
  };

  if (!filtered.length) return <Empty text="No 404 errors detected" />;

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto border border-dark-border/40 rounded-xl bg-dark-bg3/10">
        <ColorableTable id="OrganicAuditTab-1"><table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="bg-dark-bg2 border-b-2 border-dark-border text-dark-text3">
              <th className="px-2 py-2.5 w-6"></th>
              {renderHeader("url", "Page URL")}
              {renderHeader("sessions", "Sessions", "right")}
              <th className="px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text3 uppercase tracking-wider">Issues</th>
              {onAssignTask && <th className="px-2 py-2.5 text-right text-[10px] font-semibold text-dark-text3 uppercase tracking-wider w-24">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-dark-border/50">
            {paginated.map((page: any) => {
              const open = expanded === page.url;
              const fourOhFourIssues = (page.issues ?? []).filter((iss: any) => iss.type === "404" || iss.label?.toLowerCase().includes("404"));

              return (
                <React.Fragment key={page.url}>
                  <tr
                    className="border-b border-dark-border/50 hover:bg-dark-bg3/50 cursor-pointer transition-colors h-10"
                    onClick={() => setExpanded(open ? null : page.url)}
                  >
                    <td className="px-2 py-2 text-center">
                      {open ? <ChevronDown size={12} className="text-dark-text3" /> : <ChevronRight size={12} className="text-dark-text3" />}
                    </td>
                    <td className="px-2 py-2 font-mono text-[11px] text-dark-text2">
                      <PageLink url={page.url} />
                    </td>
                    <td className="px-2 py-2 text-right font-semibold tabular-nums text-dark-text">
                      {page.sessions?.toLocaleString() ?? 0}
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex flex-wrap gap-1">
                        {fourOhFourIssues.map((iss: any, idx: number) => (
                          <span key={idx} className="badge-err text-[8.5px] px-1.5 py-0.5">{iss.label}</span>
                        ))}
                      </div>
                    </td>
                    {onAssignTask && (
                      <td className="px-2 py-2 text-right">
                        <AssignTaskButton compact onClick={() => onAssignTask(
                          `Fix 404 Error: ${page.url.split("/").pop()}`,
                          page.url,
                          pageIssueDescription(page, startDate, endDate, fourOhFourIssues)
                        )} />
                      </td>
                    )}
                  </tr>
                  {open && (
                    <tr className="bg-dark-bg2/40">
                      <td colSpan={onAssignTask ? 5 : 4} className="p-4 border-t border-dark-border/50">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                          <div>
                            <h4 className="font-bold text-dark-text mb-2">Detected Issues</h4>
                            <div className="space-y-2">
                              {fourOhFourIssues.map((iss: any, idx: number) => (
                                <div key={idx} className="bg-dark-bg3 p-2 rounded border border-dark-border">
                                  <div className="flex items-center gap-1.5 font-semibold text-red-400">
                                    <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                                    {iss.label}
                                  </div>
                                  <p className="text-[11px] text-dark-text2 mt-1">{iss.detail}</p>
                                  <div className="text-[10px] text-emerald-400 mt-1 font-semibold">Recommended Fix: {iss.fix}</div>
                                </div>
                              ))}
                            </div>
                          </div>
                          <div className="bg-dark-bg3 p-3 rounded-xl border border-dark-border h-fit">
                            <h4 className="font-bold text-dark-text mb-2">Page Metrics</h4>
                            <div className="grid grid-cols-2 gap-3 text-[11px]">
                              <div>
                                <span className="text-dark-text3">Sessions (Organic):</span>
                                <div className="text-sm font-bold text-dark-text mt-0.5">{page.sessions?.toLocaleString() ?? 0}</div>
                              </div>
                              <div>
                                <span className="text-dark-text3">Revenue:</span>
                                <div className="text-sm font-bold text-dark-text mt-0.5">${page.revenue?.toLocaleString() ?? 0}</div>
                              </div>
                              <div>
                                <span className="text-dark-text3">Units Sold:</span>
                                <div className="text-sm font-bold text-dark-text mt-0.5">{page.units_sold?.toLocaleString() ?? 0}</div>
                              </div>
                              <div>
                                <span className="text-dark-text3">AOV:</span>
                                <div className="text-sm font-bold text-dark-text mt-0.5">${page.aov?.toFixed(2) ?? "0.00"}</div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table></ColorableTable>
      </div>
      <TablePagination
        currentPage={currentPage}
        totalPages={totalPages}
        pageSize={pageSize}
        totalCount={filtered.length}
        onPageChange={setCurrentPage}
        onPageSizeChange={setPageSize}
      />
    </div>
  );
}

// == GSC Page Reports Table ==
const DEFAULT_VISIBLE_COLUMNS = {
  previous_clicks: true,
  current_clicks: true,
  click_change: true,
  previous_impressions: true,
  current_impressions: true,
  actions: true,
};

const COLUMN_LABELS = {
  previous_clicks: "Prev Clicks",
  current_clicks: "Current Clicks",
  click_change: "Click Change",
  previous_impressions: "Prev Impressions",
  current_impressions: "Current Impressions",
  actions: "Actions",
};

function GscPageReportsTable({ startDate, endDate, onAssignTask }: {
  startDate: string;
  endDate: string;
  onAssignTask?: (name: string, value: string, desc?: string) => void;
}) {
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useUserPreferenceState("seo.pages.pageSize", 15);
  const [pageSearch, setPageSearch] = useUserPreferenceState("seo.pages.search", "");
  const [pageReportType, setPageReportType] = useState<"growing" | "loss" | "zero_click">("growing");
  const [sortField, setSortField] = useUserPreferenceState<string | null>("seo.pages.sortField", null);
  const [sortDirection, setSortDirection] = useUserPreferenceState<"asc" | "desc">("seo.pages.sortDirection", "desc");
  const [visibleColumns, setVisibleColumns] = useUserPreferenceState("seo.pages.visibleColumns", DEFAULT_VISIBLE_COLUMNS);
  const [showColumnsDropdown, setShowColumnsDropdown] = useState(false);

  const { data: pagesData, isFetching: isPagesLoading } = useGetGSCPagesQuery({ startDate, endDate });

  const activePagesData = useMemo(() => {
    if (!pagesData) return [];
    switch (pageReportType) {
      case "growing": return pagesData.fastest_growing_pages || [];
      case "loss": return pagesData.traffic_loss_pages || [];
      case "zero_click": return pagesData.zero_click_pages || [];
      default: return pagesData.fastest_growing_pages || [];
    }
  }, [pagesData, pageReportType]);

  const filteredPages = useMemo(() => {
    return activePagesData.filter((p: any) =>
      (p.page || "").toLowerCase().includes(pageSearch.toLowerCase())
    );
  }, [activePagesData, pageSearch]);

  const sortedPages = useMemo(() => {
    if (!sortField) return filteredPages;
    return [...filteredPages].sort((a, b) => {
      let aVal = a[sortField];
      let bVal = b[sortField];
      
      if (sortField === "current_clicks" && aVal === undefined) aVal = a.clicks;
      if (sortField === "current_clicks" && bVal === undefined) bVal = b.clicks;
      if (sortField === "current_impressions" && aVal === undefined) aVal = a.impressions;
      if (sortField === "current_impressions" && bVal === undefined) bVal = b.impressions;

      if (aVal === undefined || aVal === null) return 1;
      if (bVal === undefined || bVal === null) return -1;
      
      if (typeof aVal === "string" && typeof bVal === "string") {
        return sortDirection === "asc"
          ? aVal.localeCompare(bVal)
          : bVal.localeCompare(aVal);
      }
      return sortDirection === "asc"
        ? (aVal > bVal ? 1 : aVal < bVal ? -1 : 0)
        : (bVal > aVal ? 1 : bVal < aVal ? -1 : 0);
    });
  }, [filteredPages, sortField, sortDirection]);

  const paginatedPages = useMemo(() => {
    return sortedPages.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  }, [sortedPages, currentPage, pageSize]);

  const totalPages = Math.ceil(sortedPages.length / pageSize) || 1;

  useEffect(() => {
    setCurrentPage(1);
    setSortField(null);
    setSortDirection("desc");
  }, [pageReportType]);

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDirection("desc");
    }
    setCurrentPage(1);
  };

  const renderSortableHeader = (field: string, label: string, align: "left" | "right" | "center" = "left") => {
    const active = sortField === field;
    const isDesc = sortDirection === "desc";
    const justify = align === "right" ? "justify-end text-right w-full" : align === "center" ? "justify-center text-center w-full" : "justify-start text-left";
    const widthClass = align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";
    return (
      <th 
        className={`px-2 py-2.5 cursor-pointer select-none group ${widthClass} text-[10px] font-semibold text-dark-text3 uppercase tracking-wider border-b-2 border-dark-border`}
        onClick={() => handleSort(field)}
      >
        <span className={`inline-flex items-center gap-1 transition-colors ${justify} ${active ? "text-indigo-400 font-bold" : "text-dark-text3 hover:text-dark-text2"}`}>
          {label}
          {active ? (
            isDesc ? <ArrowDown size={10} className="shrink-0" /> : <ArrowUp size={10} className="shrink-0" />
          ) : (
            <ArrowUpDown size={10} className="opacity-20 group-hover:opacity-60 transition-opacity shrink-0" />
          )}
        </span>
      </th>
    );
  };

  if (isPagesLoading && !pagesData) return <PageLoadingBoundary compact loading={!!(isPagesLoading && !pagesData)} skeleton={(
    <BodySkeleton name="Organic Audit" kind="table" labels={["Page URL","Issues","Actions"]} rows={4} />
  )}>{null}</PageLoadingBoundary>;

  return <PageLoadingBoundary compact loading={!!(isPagesLoading && !pagesData)} skeleton={(
    <BodySkeleton name="Organic Audit" kind="table" labels={["Page URL","Issues","Actions"]} rows={4} />
  )}>{(
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 bg-dark-bg3 p-0.5 rounded-lg border border-dark-border">
          {["growing", "loss", "zero_click"].map((type) => (
            <button
              key={type}
              onClick={() => setPageReportType(type as any)}
              className={`text-[11px] font-semibold px-2.5 py-1 rounded-md transition-colors ${
                pageReportType === type ? "bg-dark-bg2 text-indigo-400" : "text-dark-text3 hover:text-dark-text2"
              }`}
            >
              {type === "growing" ? "Fastest Growing" : type === "loss" ? "Traffic Loss" : "Zero-Click Pages"}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {/* Columns Dropdown */}
          <ColumnVisibilityMenu menu="seo-organic-audit" columns={Object.entries(COLUMN_LABELS).map(([key, label]) => ({ key: key as keyof typeof DEFAULT_VISIBLE_COLUMNS, label }))} isVisible={key => visibleColumns[key]} onToggle={key => setVisibleColumns(prev => ({ ...prev, [key]: !prev[key] }))} onReset={() => setVisibleColumns(DEFAULT_VISIBLE_COLUMNS)} onShowAll={() => setVisibleColumns(Object.fromEntries(Object.keys(COLUMN_LABELS).map(key => [key, true])) as typeof DEFAULT_VISIBLE_COLUMNS)} />

          <div className="flex items-center gap-2 bg-dark-bg3 border border-dark-border px-3 py-1.5 rounded-lg w-full sm:w-64">
            <Search size={12} className="text-dark-text3" />
            <input
              type="text"
              value={pageSearch}
              onChange={(e) => setPageSearch(e.target.value)}
              placeholder="Search GSC pages..."
              className="bg-transparent outline-none text-xs text-dark-text w-full"
            />
          </div>
        </div>
      </div>

      <div className="overflow-x-auto border border-dark-border/40 rounded-xl bg-dark-bg3/10">
        <ColorableTable id="OrganicAuditTab-2"><table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="bg-dark-bg2 border-b-2 border-dark-border text-dark-text3">
              <th className="sticky top-0 bg-dark-bg2 z-10 px-2 py-2.5 text-[10px] font-semibold text-dark-text3 uppercase tracking-wider border-b-2 border-dark-border">Page URL</th>
              {pageReportType !== "zero_click" && visibleColumns.previous_clicks && renderSortableHeader("previous_clicks", "Prev Clicks", "right")}
              {visibleColumns.current_clicks && renderSortableHeader("current_clicks", "Current Clicks", "right")}
              {pageReportType !== "zero_click" && visibleColumns.click_change && renderSortableHeader("click_change", "Click Change", "right")}
              {pageReportType !== "zero_click" && visibleColumns.previous_impressions && renderSortableHeader("previous_impressions", "Prev Impressions", "right")}
              {visibleColumns.current_impressions && renderSortableHeader("current_impressions", "Current Impressions", "right")}
              {onAssignTask && visibleColumns.actions && <th className="sticky top-0 bg-dark-bg2 z-10 px-2 py-2.5 text-right text-[10px] font-semibold text-dark-text3 uppercase tracking-wider w-24 border-b-2 border-dark-border">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-dark-border/50">
            {paginatedPages.length === 0 ? (
              <tr>
                <td 
                  colSpan={
                    1 + 
                    (pageReportType !== "zero_click" && visibleColumns.previous_clicks ? 1 : 0) +
                    (visibleColumns.current_clicks ? 1 : 0) +
                    (pageReportType !== "zero_click" && visibleColumns.click_change ? 1 : 0) +
                    (pageReportType !== "zero_click" && visibleColumns.previous_impressions ? 1 : 0) +
                    (visibleColumns.current_impressions ? 1 : 0) +
                    (onAssignTask && visibleColumns.actions ? 1 : 0)
                  } 
                  className="p-4 text-center text-dark-text3"
                >
                  No GSC pages found.
                </td>
              </tr>
            ) : (
              paginatedPages.map((row: any, idx: number) => {
                const isZero = pageReportType === "zero_click";
                const clickChg = row.click_change || 0;
                const pageUrl = row.page || "";
                const desc = `SEO Page review required. URL: ${pageUrl}. Clicks: ${row.current_clicks || row.clicks || 0}, Impressions: ${row.current_impressions || row.impressions || 0}. Recommendation: Audit internal links and improve meta description/CTR optimization.`;

                return (
                  <tr key={idx} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors h-[52px]">
                    <td className="px-2 py-2 font-mono">
                      <div className="flex items-center gap-2">
                        {row.image_url && (
                          <img src={row.image_url} alt="" className="w-8 h-8 rounded object-cover border border-dark-border" />
                        )}
                        <PageLink url={pageUrl} />
                      </div>
                    </td>
                    {!isZero && visibleColumns.previous_clicks && (
                      <td className="px-2 py-2 text-right tabular-nums text-dark-text3">{row.previous_clicks?.toLocaleString() ?? 0}</td>
                    )}
                    {visibleColumns.current_clicks && (
                      <td className="px-2 py-2 text-right tabular-nums font-bold text-dark-text">{(row.current_clicks ?? row.clicks)?.toLocaleString() ?? 0}</td>
                    )}
                    {!isZero && visibleColumns.click_change && (
                      <td className={`px-2 py-2 text-right tabular-nums font-semibold ${clickChg > 0 ? "text-emerald-400" : clickChg < 0 ? "text-red-400" : "text-dark-text3"}`}>
                        {clickChg > 0 ? `+${clickChg}` : clickChg}
                      </td>
                    )}
                    {!isZero && visibleColumns.previous_impressions && (
                      <td className="px-2 py-2 text-right tabular-nums text-dark-text3">{row.previous_impressions?.toLocaleString() ?? 0}</td>
                    )}
                    {visibleColumns.current_impressions && (
                      <td className="px-2 py-2 text-right tabular-nums text-dark-text2">{(row.current_impressions ?? row.impressions)?.toLocaleString() ?? 0}</td>
                    )}
                    {onAssignTask && visibleColumns.actions && (
                      <td className="px-2 py-2 text-right">
                        <AssignTaskButton compact onClick={() => onAssignTask(
                          `Optimize Page CTR: ${pageUrl.split("/").pop()}`,
                          pageUrl,
                          desc
                        )} />
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table></ColorableTable>
      </div>
      <TablePagination
        currentPage={currentPage}
        totalPages={totalPages}
        pageSize={pageSize}
        totalCount={filteredPages.length}
        onPageChange={setCurrentPage}
        onPageSizeChange={setPageSize}
      />
    </div>
  )}</PageLoadingBoundary>;
}

// == Main Component Export ==
export default function OrganicAuditTab({ startDate, endDate, onAssignTask, access = FULL_ACCESS }: Props) {
  const [requestedSubTab, setSubTab] = useState<"404" | "gsc-pages" | "technical-audit">("technical-audit");
  const allowedSubTabs = ([
    access.technicalAudit && "technical-audit",
    access.pageReports && "gsc-pages",
    access.errors404 && "404",
  ].filter(Boolean)) as ("404" | "gsc-pages" | "technical-audit")[];
  // A sub-tab switched off while open falls back to the first allowed one.
  const subTab = allowedSubTabs.includes(requestedSubTab) ? requestedSubTab : allowedSubTabs[0];
  const [exporting, setExporting] = useState(false);

  const { currentData: rawData, isFetching, isError, refetch } = useGetOrganicAuditQuery({ startDate, endDate });

  const data = rawData as any;
  const loading = !data && isFetching;

  if (loading) return (
    <PageLoadingBoundary skeletonKey="seo" name="Organic SEO Audit" loading={loading} error={isError} scope="local" contentOnly tab={subTab}>
<BodySkeleton name="Organic Audit" kind="paragraph" rows={5} />
</PageLoadingBoundary>
  );

  if (isError || !data) return (
    <PageLoadingBoundary skeletonKey="seo" name="Organic SEO Audit" loading={loading} error={isError} scope="local" contentOnly tab={subTab}>
<div className="card border-red-500/20 bg-red-500/5 text-red-300 text-xs p-4 flex items-center gap-3">
      <AlertCircle size={14} className="shrink-0" />
      Failed to load organic audit.
      <button onClick={() => refetch()} className="ml-auto btn-secondary text-[10px]">Retry</button>
    </div>
</PageLoadingBoundary>
  );

  const pages_404_count = (data.page_issue_report ?? []).filter((p: any) => p.issues?.some((i: any) => i.type === "404")).length;

  return (
    <PageLoadingBoundary skeletonKey="seo" name="Organic SEO Audit" loading={loading} error={isError} scope="local" contentOnly tab={subTab}>
<ImagePreviewAllowed.Provider value={access.imagePreview}>
    <div className="space-y-4">
      {/* Main Tab Container */}
      <div className="bg-dark-bg2 border border-dark-border rounded-xl overflow-hidden shadow-sm">
        {/* Navigation tabs */}
        <div className="flex flex-wrap items-center gap-1 px-2.5 py-1 bg-dark-bg3/30 border-b border-dark-border">
          {access.technicalAudit && (
          <button
            onClick={() => setSubTab("technical-audit")}
            className={`text-xs font-medium px-2.5 py-1 rounded-md transition-colors ${
              subTab === "technical-audit"
                ? "bg-dark-accent !text-white border border-dark-accent [&_*]:!text-white"
                : "text-dark-text3 hover:text-dark-text hover:bg-dark-bg3/40"
            }`}
          >
            Technical Audit
          </button>
          )}
          {access.pageReports && (
          <button
            onClick={() => setSubTab("gsc-pages")}
            className={`text-xs font-medium px-2.5 py-1 rounded-md transition-colors ${
              subTab === "gsc-pages"
                ? "bg-dark-accent !text-white border border-dark-accent [&_*]:!text-white"
                : "text-dark-text3 hover:text-dark-text hover:bg-dark-bg3/40"
            }`}
          >
            Page Reports
          </button>
          )}
          {access.errors404 && (
          <button
            onClick={() => setSubTab("404")}
            className={`text-xs font-medium px-2.5 py-1 rounded-md transition-colors ${
              subTab === "404"
                ? "bg-dark-accent !text-white border border-dark-accent [&_*]:!text-white"
                : "text-dark-text3 hover:text-dark-text hover:bg-dark-bg3/40"
            }`}
          >
            404 Errors ({pages_404_count})
          </button>
          )}
        </div>

        <div className="p-4">
          {!subTab && <Empty text="No Organic Audit views are enabled for your account." />}
          {subTab === "technical-audit" && (
            <TechnicalAuditTab
              startDate={startDate}
              endDate={endDate}
            />
          )}
          {subTab === "gsc-pages" && (
            <GscPageReportsTable
              startDate={startDate}
              endDate={endDate}
              onAssignTask={onAssignTask}
            />
          )}
          {subTab === "404" && (
            <FourOhFourTable
              pages={data.page_issue_report ?? []}
              startDate={startDate}
              endDate={endDate}
              onAssignTask={onAssignTask}
            />
          )}
        </div>
      </div>
    </div>
    </ImagePreviewAllowed.Provider>
</PageLoadingBoundary>
  );
}
