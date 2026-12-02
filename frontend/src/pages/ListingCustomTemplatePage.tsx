import { PanelTitle } from "../components/products/PanelTitle";
import { FilterToolbar, calendarDateFilters, CustomizeViewButton, FiltersColumnsDropdown } from "../components/custom-pages/Filters";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import ColorableTable from "../components/table/ColorableTable";
import { CollectionSkeleton } from "./skeletons/OperationsSkeletons";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Clock3, Download, ExternalLink, FilePlus2, Image as ImageIcon, Link2, PackageSearch, RefreshCw, Save, Search, Upload, X } from "lucide-react";
import { api } from "../lib/api";
import { allListingBatches, changedListingStyleFields, filterListingBatches } from "../lib/listingCustomTemplate";
import type { ListingAuditStage, ListingBatch, ListingInventoryCandidate, ListingRun, ListingRunStage, ListingSource, ListingSourceType, ListingStyle, ListingStyleUpdate, ListingViewId, ListingWorkspace } from "../lib/listingCustomTemplate";
import { CustomDataTable } from "../components/custom-pages/CustomDataTable";
import { ProductTablePagination } from "../components/ProductTableChrome";
import { WorkfolioRecordModal } from "../components/custom-pages/WorkfolioRecordModal";

type Props = { pageId: string; title: string; embedded?: boolean };

const VIEWS: Array<{ id: ListingViewId; label: string }> = [
  { id: "all", label: "All batches" },
  { id: "incoming", label: "Incoming" },
  { id: "needs_attention", label: "Needs Attention" },
  { id: "ready_published", label: "Ready / Published" },
];

const STORES = [
  { id: "tdo", label: "The Dress Outlet" },
  { id: "wdo", label: "WDO" },
  { id: "im", label: "IM" },
  { id: "kos", label: "Kos Couture" },
  { id: "faire", label: "Faire" },
];

const SOURCE_TYPES: Array<{ id: ListingSourceType; label: string; placeholder: string }> = [
  { id: "upload", label: "File (Excel, CSV, PDF, Google Sheet)", placeholder: "Choose a file or paste link" },
  { id: "image", label: "Product image", placeholder: "Choose an image or paste link" },
  { id: "freshdesk", label: "Freshdesk ticket", placeholder: "Paste the ticket number" },
];

const ACTIVE_RUN_STATUSES = new Set(["starting", "running"]);
const READY_STYLE_STATUSES = new Set(["line_sheet_ready", "ready_for_review", "awaiting_approval", "approved", "executing", "verifying", "live_verified"]);
type DetailView = "results" | "drafts" | "publish";
const stageView = (stage: ListingAuditStage): DetailView =>
  stage === "resolve_missing_information"
    ? "drafts"
    : ["shopify_preflight", "prepare_listing_plan", "execute_listing", "verify_live"].includes(stage)
      ? "publish"
      : "results";
type BatchColumn = "vendor" | "status" | "owner" | "stores" | "sources" | "styles" | "variants" | "received" | "next_action";
const DEFAULT_COLUMNS: BatchColumn[] = ["vendor", "status", "owner", "stores", "sources", "styles", "variants", "received", "next_action"];
const COLUMN_LABELS: Record<BatchColumn, string> = { vendor: "Vendor", status: "Status", owner: "Owner", stores: "Stores", sources: "Sources", styles: "Styles", variants: "Variants", received: "Received", next_action: "Next action" };
const batchStatusTone = (status: string) => {
  const value = status.toLocaleLowerCase();
  if (value.includes("awaiting_approval")) return "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300";
  if (/publish|live|complete|ready|approved|verified/.test(value)) return "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300";
  if (/missing|fail|error/.test(value)) return "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300";
  if (/review|attention|block/.test(value)) return "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300";
  return "border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300";
};

const VIKTOR_STAGES: Array<{ id: ListingAuditStage; label: string }> = [
  { id: "collect_sources", label: "Reading source" },
  { id: "inventory_discovery", label: "Checking inventory" },
  { id: "extract_line_sheet", label: "Finding products" },
  { id: "resolve_missing_information", label: "Completing details" },
  { id: "shopify_preflight", label: "Checking store" },
  { id: "prepare_listing_plan", label: "Preparing listing plan" },
  { id: "execute_listing", label: "Publishing to Shopify" },
  { id: "verify_live", label: "Verifying Shopify listing" },
];

const nextAuditStage = (batch: ListingBatch, completed: ListingRun): { stage: ListingAuditStage; style_ids?: string[] } | null => {
  if (completed.status !== "completed") return null;
  if (completed.stage === "collect_sources") return {
    stage: batch.sources?.some(source => source.source_type === "inventory") ? "inventory_discovery" : "extract_line_sheet",
  };
  if (completed.stage === "extract_line_sheet") {
    const missing = (batch.styles || []).filter(style => style.missing_fields.length || ["needs_attention", "requires_information", "ambiguous_match"].includes(style.status)).map(style => style.id);
    return missing.length ? { stage: "resolve_missing_information", style_ids: missing } : batch.ready_count ? { stage: "shopify_preflight" } : null;
  }
  if (completed.stage === "resolve_missing_information" && batch.ready_count) return { stage: "shopify_preflight" };
  if (completed.stage === "inventory_discovery" && (batch.inventory_summary?.pending || 0) > 0) return { stage: "inventory_discovery" };
  return null;
};

const dateLabel = (value: string | null) => value ? new Date(value).toLocaleString() : "Not recorded";
const directGoogleDriveUrl = (value: string) => {
  const match = value.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([-\w]+)/i);
  return match ? `https://drive.google.com/uc?export=download&id=${match[1]}` : value.trim();
};
const isGoogleSheetUrl = (value: string) => /docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/i.test(value.trim());
const isGoogleDriveUrl = (value: string) => /drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([-\w]+)/i.test(value.trim());
const fileSizeLabel = (size: number) => size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;

function FilePickerField({ label, helper, accept, files, multiple = false, onChange, onRemove }: {
  label: string;
  helper: string;
  accept: string;
  files: File[];
  multiple?: boolean;
  onChange: (files: File[]) => void;
  onRemove: (index: number) => void;
}) {
  return <div className="text-xs text-dark-text2">
    <span className="mb-1.5 block font-semibold">{label}</span>
    <label className="flex min-h-20 cursor-pointer items-center justify-center gap-3 rounded-xl border border-dashed border-dark-border bg-dark-bg3 px-4 py-3 text-center transition-colors hover:border-indigo-400/60 hover:bg-indigo-500/5 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20">
      <input key={files.map(file => `${file.name}-${file.lastModified}`).join("|") || "empty"} type="file" accept={accept} multiple={multiple} onChange={event => onChange(Array.from(event.target.files || []))} className="sr-only" />
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"><Upload size={16} /></span>
      <span className="min-w-0 text-left"><span className="block font-semibold text-dark-text">{files.length ? multiple ? "Add more files" : "Replace file" : multiple ? "Choose supporting files" : "Choose a file"}</span><span className="mt-0.5 block text-[10px] text-dark-text3">{helper}</span></span>
    </label>
    {files.length > 0 && <ul className="mt-2 space-y-1.5">{files.map((file, index) => <li key={`${file.name}-${file.lastModified}-${index}`} className="flex items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2"><span className="min-w-0"><span className="block truncate font-semibold text-dark-text">{file.name}</span><span className="text-[10px] text-dark-text3">{fileSizeLabel(file.size)}</span></span><button type="button" onClick={() => onRemove(index)} aria-label={`Remove ${file.name}`} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-dark-text3 hover:bg-rose-500/10 hover:text-rose-500"><X size={13} /></button></li>)}</ul>}
  </div>;
}
const statusTone = (status: string) => /fail|block|attention|missing|error/i.test(status)
  ? "text-rose-600 dark:text-rose-300"
  : /live|publish|complete|ready|approve|verified/i.test(status)
    ? "text-emerald-600 dark:text-emerald-300"
    : "text-amber-600 dark:text-amber-300";

const friendlyStatus = (status: string) => {
  if (/fail|block|attention|missing|error|review|action/i.test(status)) return "Needs your help";
  if (/live|publish|complete|ready|approve|verified/i.test(status)) return "Check complete";
  if (/start|run|collect|extract|process|preflight|progress/i.test(status)) return "Viktor is checking";
  return "Waiting to be checked";
};

const jovaniSkuDetails = (vendor: string | null | undefined, sku: string | null | undefined) => {
  if (vendor?.trim().toLocaleLowerCase() !== "jovani") return {};
  const match = sku?.trim().match(/^(JVN\d+)-(.+)-([^-]+)$/i);
  return match ? { styleNumber: match[1].toUpperCase(), color: match[2], size: match[3] } : {};
};

const requiresAction = (run: ListingRun) => {
  if (run.requires_action_prompt) return run.requires_action_prompt;
  if (typeof run.result?.requires_action_prompt === "string") return run.result.requires_action_prompt;
  return typeof run.result?.result_json?.requires_action_prompt === "string" ? run.result.result_json.requires_action_prompt : "";
};

export default function ListingCustomTemplatePage({ pageId, title, embedded = false }: Props) {
  const [workspace, setWorkspace] = useState<ListingWorkspace | null>(null);
  const [view, setView] = useState<ListingViewId>("all");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<ListingBatch | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [vendor, setVendor] = useState("");
  const [stores, setStores] = useState(["tdo"]);
  const [sourceType, setSourceType] = useState<ListingSourceType>("upload");
  const [sourceReference, setSourceReference] = useState("");
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [supportingFiles, setSupportingFiles] = useState<File[]>([]);
  const [sourceInputMode, setSourceInputMode] = useState<"browse" | "link">("browse");
  const [localImagePreview, setLocalImagePreview] = useState("");
  const [imagePreviewFailed, setImagePreviewFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionStatus, setActionStatus] = useState("");
  const [actionView, setActionView] = useState<DetailView | null>(null);
  const [activeRun, setActiveRun] = useState<ListingRun | null>(null);
  const automaticResolutionRetries = useRef(new Set<string>());
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [timeWindow, setTimeWindowValue] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [storeFilter, setStoreFilter] = useState("");
  const [vendorFilter, setVendorFilter] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [savingOwner, setSavingOwner] = useState("");
  const [pageSize, setPageSize] = useState(50);
  const [tablePage, setTablePage] = useState(1);
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<"results" | "drafts" | "publish">("results");
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [sortColumn, setSortColumn] = useState<BatchColumn>("received");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [visibleColumns, setVisibleColumns] = useState<BatchColumn[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(`listing-columns:${pageId}`) || "null");
      return Array.isArray(saved) && saved.length ? saved.filter((column): column is BatchColumn => DEFAULT_COLUMNS.includes(column)) : DEFAULT_COLUMNS;
    } catch { return DEFAULT_COLUMNS; }
  });

  const load = async () => {
    setLoading(true);
    try {
      const response = await api.customPageListing.getWorkspace(pageId);
      setWorkspace(response);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Listing workspace could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [pageId]);
  useEffect(() => {
    if (sourceType !== "image" || sourceInputMode !== "browse" || !sourceFile) { setLocalImagePreview(""); return; }
    const preview = URL.createObjectURL(sourceFile);
    setLocalImagePreview(preview);
    return () => URL.revokeObjectURL(preview);
  }, [sourceInputMode, sourceFile, sourceType]);

  useEffect(() => {
    if (!activeRun || !ACTIVE_RUN_STATUSES.has(activeRun.status)) return;
    let cancelled = false;
    let timer = 0;
    const poll = async () => {
      try {
        const response = await api.customPageListing.getRun(pageId, activeRun.batch_id, activeRun.id);
        if (cancelled) return;
        setActiveRun(response.run);
        setActionError("");
        if (ACTIVE_RUN_STATUSES.has(response.run.status)) {
          setActionStatus("Viktor is checking your source...");
          timer = window.setTimeout(() => void poll(), 2500);
          return;
        }
        setActionStatus("");
        await load();
        const detailResponse = await api.customPageListing.getBatch(pageId, response.run.batch_id);
        if (cancelled) return;
        setDetail(detailResponse.batch);
        const next = nextAuditStage(detailResponse.batch, response.run);
        if (next) {
          setActionStatus("Viktor is continuing the check...");
          const started = await api.customPageListing.startRun(pageId, response.run.batch_id, next);
          if (!cancelled) {
            setActiveRun(started.run);
            setActionStatus("Viktor is checking your source...");
          }
        } else if (response.run.status === "completed" && ["shopify_preflight", "inventory_discovery"].includes(response.run.stage)) {
          setActionStatus("Check complete. Open the result to review it.");
        }
      } catch (reason) {
        if (cancelled) return;
        setActionError(reason instanceof Error ? reason.message : "Viktor status could not be checked.");
        timer = window.setTimeout(() => void poll(), 5000);
      }
    };
    timer = window.setTimeout(() => void poll(), 1000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [activeRun?.id, pageId]);

  const allBatches = useMemo(() => allListingBatches(workspace?.views || {}), [workspace]);
  const batches = useMemo(() => filterListingBatches(view === "all" ? allBatches : workspace?.views[view] || [], {
    search, status: statusFilter, store: storeFilter, vendor: vendorFilter, owner: ownerFilter, dateFrom, dateTo,
  }), [allBatches, dateFrom, dateTo, ownerFilter, search, statusFilter, storeFilter, vendorFilter, view, workspace]);
  const sortedBatches = useMemo(() => [...batches].sort((left, right) => {
    const value = (batch: ListingBatch): string | number => {
      if (sortColumn === "stores") return batch.target_stores.join(", ");
      if (sortColumn === "sources") return batch.source_count;
      if (sortColumn === "styles") return batch.style_count;
      if (sortColumn === "variants") return batch.variant_count;
      if (sortColumn === "received") return batch.received_at || "";
      return String(batch[sortColumn] || "");
    };
    const a = value(left), b = value(right);
    const result = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? result : -result;
  }), [batches, sortColumn, sortDirection]);
  useEffect(() => {
    if (!detailOpen && !batches.some(batch => batch.id === selectedId)) setSelectedId(batches[0]?.id || "");
  }, [batches, detailOpen, selectedId]);
  const selected = useMemo(
    () => batches.find(batch => batch.id === selectedId) || (detail?.id === selectedId ? detail : null),
    [batches, detail, selectedId],
  );
  const progressRun = activeRun?.batch_id === selectedId && ACTIVE_RUN_STATUSES.has(activeRun.status) ? activeRun : null;
  const progressRuns = detail && detail.id === progressRun?.batch_id ? detail.runs || [] : progressRun ? [progressRun] : [];
  useEffect(() => {
    if (!selectedId) { setDetail(null); setDetailError(""); return; }
    let cancelled = false;
    setDetail(null); setDetailLoading(true); setDetailError("");
    void api.customPageListing.getBatch(pageId, selectedId).then(response => {
      if (!cancelled) setDetail(response.batch);
    }).catch(reason => {
      if (!cancelled) setDetailError(reason instanceof Error ? reason.message : "Batch details could not be loaded.");
    }).finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [pageId, selectedId]);
  useEffect(() => {
    const serverRun = detail?.runs?.find(run => ACTIVE_RUN_STATUSES.has(run.status));
    if (serverRun && serverRun.id !== activeRun?.id) setActiveRun(serverRun);
    else if (!serverRun && activeRun && activeRun.batch_id === detail?.id && !ACTIVE_RUN_STATUSES.has(activeRun.status)) setActiveRun(null);
  }, [activeRun?.batch_id, activeRun?.id, activeRun?.status, detail?.id, detail?.runs]);

  const openView = (next: ListingViewId) => { setView(next); setSelectedId(""); };
  const openBatch = (batchId: string) => { setSelectedId(batchId); setDetailTab("results"); setActionError(""); setActionStatus(""); setActionView(null); setDetailOpen(true); };
  const changeSort = (column: BatchColumn) => {
    if (sortColumn === column) setSortDirection(direction => direction === "asc" ? "desc" : "asc");
    else { setSortColumn(column); setSortDirection("asc"); }
  };
  const changeColumns = (columns: BatchColumn[]) => {
    const next = columns.length ? columns : ["vendor" as BatchColumn];
    setVisibleColumns(next);
    localStorage.setItem(`listing-columns:${pageId}`, JSON.stringify(next));
  };
  const exportBatches = () => {
    const escape = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const rows = sortedBatches.map(batch => visibleColumns.map(column => {
      if (column === "stores") return batch.target_stores.join(", ");
      if (column === "sources") return batch.source_count;
      if (column === "styles") return batch.style_count;
      if (column === "variants") return batch.variant_count;
      if (column === "received") return batch.received_at || "";
      return batch[column] || "";
    }));
    const csv = [visibleColumns.map(column => COLUMN_LABELS[column]), ...rows].map(row => row.map(escape).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `${title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${view}.csv`; link.click(); URL.revokeObjectURL(url);
  };
  const refreshBatch = async (batchId: string) => {
    await load();
    const response = await api.customPageListing.getBatch(pageId, batchId);
    setDetail(response.batch);
  };
  const saveOwner = async (batchId: string, owner: string) => {
    setSavingOwner(batchId); setActionError("");
    try {
      const { batch } = await api.customPageListing.updateBatch(pageId, batchId, { owner });
      setWorkspace(current => current ? { ...current, views: Object.fromEntries(Object.entries(current.views).map(([key, rows]) => [key, rows.map(item => item.id === batch.id ? batch : item)])) as ListingWorkspace["views"] } : current);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "The batch owner could not be updated.");
    } finally { setSavingOwner(""); }
  };
  const startStage = async (batchId: string, stage: ListingAuditStage, options: { style_ids?: string[]; retry_run_id?: string; plan_hash?: string } = {}) => {
    setActionView(stageView(stage));
    setSubmitting(true); setActionError(""); setActionStatus(`Starting ${stage.replaceAll("_", " ")}...`);
    try {
      const started = await api.customPageListing.startRun(pageId, batchId, { stage, ...options });
      setActiveRun(started.run);
      setActionStatus(`Viktor ${stage.replaceAll("_", " ")} ${started.created ? "started" : "resumed"}.`);
      await refreshBatch(batchId);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "The Viktor stage could not be started.");
      setActionStatus("");
    } finally {
      setSubmitting(false);
    }
  };
  const updateStyle = async (batchId: string, styleId: string, payload: ListingStyleUpdate) => {
    setActionView(READY_STYLE_STATUSES.has(detail?.styles?.find(style => style.id === styleId)?.status || "") ? "publish" : "drafts");
    setSubmitting(true); setActionError(""); setActionStatus("Saving line-sheet changes...");
    try {
      await api.customPageListing.updateStyle(pageId, batchId, styleId, payload);
      await refreshBatch(batchId);
      setActionStatus("Line-sheet changes saved. Any earlier review plan must be regenerated.");
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "The style could not be saved.");
      setActionStatus("");
    } finally { setSubmitting(false); }
  };
  const reviewPlan = async (batchId: string, planHash: string, decision: "approve" | "reject", styleIds?: string[], reason?: string) => {
    setActionView("publish");
    setSubmitting(true); setActionError(""); setActionStatus(`${decision === "approve" ? "Approving" : "Rejecting"} listing plan...`);
    try {
      await api.customPageListing.reviewPlan(pageId, batchId, planHash, { decision, style_ids: styleIds, reason });
      await refreshBatch(batchId);
      setActionStatus(`Listing plan ${decision === "approve" ? "approved" : "rejected"}.`);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "The listing plan review could not be saved.");
      setActionStatus("");
    } finally { setSubmitting(false); }
  };
  const downloadLineSheet = async (batchId: string) => {
    setActionView("drafts");
    setSubmitting(true); setActionError(""); setActionStatus("Preparing line-sheet CSV...");
    try {
      await api.customPageListing.downloadLineSheet(pageId, batchId);
      setActionStatus("Line-sheet CSV downloaded.");
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "The line sheet could not be downloaded.");
      setActionStatus("");
    } finally { setSubmitting(false); }
  };
  const downloadInventoryDiscovery = async (batchId: string) => {
    setActionView("results");
    setActionError("");
    try {
      await api.customPageListing.downloadInventoryDiscovery(pageId, batchId);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "The inventory discovery could not be downloaded.");
    }
  };
  const promoteInventoryCandidates = async (batchId: string, candidateIds: string[]) => {
    setActionView("drafts");
    setSubmitting(true); setActionError(""); setActionStatus("Adding selected SKUs to listing preparation...");
    try {
      const response = await api.customPageListing.promoteInventoryCandidates(pageId, batchId, candidateIds);
      setDetailTab("drafts");
      await refreshBatch(batchId);
      setActionStatus(`${response.promoted} SKU${response.promoted === 1 ? "" : "s"} added. Viktor is completing details from the official vendor website.`);
      await startStage(batchId, "resolve_missing_information", { style_ids: response.style_ids });
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "The selected SKUs could not be added to listing preparation.");
      setActionStatus("");
    } finally { setSubmitting(false); }
  };
  const syncSources = async (batchId: string) => {
    setActionView("results");
    setSubmitting(true); setActionError(""); setActionStatus("Collecting Freshdesk attachments...");
    try {
      const result = await api.customPageListing.syncSources(pageId, batchId);
      await refreshBatch(batchId);
      setActionStatus(result.sources_added ? `${result.sources_added} Freshdesk attachment${result.sources_added === 1 ? "" : "s"} collected.` : "Freshdesk attachments are already collected.");
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "Freshdesk attachments could not be collected.");
      setActionStatus("");
    } finally { setSubmitting(false); }
  };
  const downloadSource = async (batchId: string, source: ListingSource) => {
    setActionView("results");
    setActionError("");
    try {
      await api.customPageListing.downloadSource(pageId, batchId, source.id, source.name || "listing-source");
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "The source file could not be downloaded.");
    }
  };
  const addBatchSource = async (batchId: string, file: File) => {
    setActionView("results");
    setSubmitting(true); setActionError(""); setActionStatus(`Adding ${file.name}...`);
    try {
      await api.customPageListing.uploadSource(pageId, batchId, file);
      await refreshBatch(batchId);
      setActionStatus(`${file.name} added to this batch.`);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "The product file could not be added.");
      setActionStatus("");
    } finally { setSubmitting(false); }
  };
  const submitIntake = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setActionView("results");
    setSubmitting(true); setActionError(""); setActionStatus("Saving your source...");
    const reference = sourceReference.trim();
    const isFileSource = intakeNeedsFile;
    let createdBatchId = "";
    try {
      if (isFileSource && (!sourceFile || sourceFile.size > 25 * 1024 * 1024)) {
        throw new Error(sourceFile ? "Files must be 25 MB or smaller." : "Choose a file to upload.");
      }
      if (supportingFiles.some(file => file.size > 25 * 1024 * 1024)) throw new Error("Every supporting file must be 25 MB or smaller.");
      const isSheet = isGoogleSheetUrl(reference);
      const isDrive = isGoogleDriveUrl(reference);
      const source = sourceType === "image"
        ? { source_type: sourceType, name: "Google Drive image", url: directGoogleDriveUrl(reference), metadata: { kind: "google_drive_image", original_url: reference } }
        : sourceType === "url" || (sourceType === "upload" && sourceInputMode === "link")
          ? { source_type: "url" as const, name: isSheet ? "Google Sheet" : isDrive ? "Google Drive file" : "Vendor file link", url: reference, metadata: { kind: isSheet ? "google_sheet" : isDrive ? "google_drive" : "link", original_url: reference } }
          : sourceType === "freshdesk"
            ? { source_type: sourceType, name: "Freshdesk ticket", external_id: reference }
            : { source_type: sourceType, name: reference };
      const created = await api.customPageListing.createBatch(pageId, {
        vendor: vendor.trim(), target_stores: stores, sources: isFileSource ? [] : [source],
      });
      createdBatchId = created.batch.id;
      setView("all"); setSelectedId(created.batch.id); setDetail(created.batch);
      let hasInventorySource = sourceType === "inventory" || Boolean(created.batch.sources?.some(s => s.source_type === "inventory"));
      const files = [...(isFileSource && sourceFile ? [{ file: sourceFile, sourceType: sourceType as "upload" | "inventory" | "image" }] : []), ...supportingFiles.map(file => ({ file, sourceType: undefined }))];
      for (const item of files) {
        const { file } = item;
        setActionStatus(`Adding ${file.name}...`);
        const uploaded = await api.customPageListing.uploadSource(pageId, created.batch.id, file, item.sourceType);
        if (uploaded.source.source_type === "inventory") hasInventorySource = true;
      }
      const firstStage: ListingAuditStage = hasInventorySource ? "inventory_discovery" : "collect_sources";
      setActionStatus("Viktor is checking your source...");
      const started = await api.customPageListing.startRun(pageId, created.batch.id, { stage: firstStage });
      setActiveRun(started.run);
      setActionStatus(started.created ? "Viktor started checking your source." : "Viktor continued checking your source.");
      setVendor(""); setSourceReference(""); setSourceFile(null); setSupportingFiles([]); setSourceInputMode("browse");
      await load();
      setSelectedId(created.batch.id);
      const detailResponse = await api.customPageListing.getBatch(pageId, created.batch.id);
      setDetail(detailResponse.batch);
      setIntakeOpen(false);
      setDetailTab("results");
      setDetailOpen(true);
    } catch (reason) {
      if (createdBatchId) {
        setSelectedId(createdBatchId); setIntakeOpen(false); setDetailOpen(true);
        setActionError(`Your source was saved, but Viktor could not start checking it. Open this item to try again. ${reason instanceof Error ? reason.message : ""}`.trim());
        try {
          const response = await api.customPageListing.getBatch(pageId, createdBatchId);
          setDetail(response.batch);
          const running = response.batch.runs?.find(run => ACTIVE_RUN_STATUSES.has(run.status));
          if (running) setActiveRun(running);
        } catch { /* The workspace refresh below will reload the saved batch. */ }
      } else {
        setActionError(reason instanceof Error ? reason.message : "Your source could not be checked.");
      }
      setActionStatus("");
      await load();
    } finally {
      setSubmitting(false);
    }
  };
  useEffect(() => {
    if (!detail || submitting || (activeRun && ACTIVE_RUN_STATUSES.has(activeRun.status))) return;
    const failed = detail.runs?.find(run =>
      run.stage === "resolve_missing_information"
      && run.status === "needs_review"
      && typeof run.result?.contract_error === "string"
      && !run.parent_run_id
      && !detail.runs?.some(child => child.parent_run_id === run.id)
    );
    if (!failed || automaticResolutionRetries.current.has(failed.id)) return;
    automaticResolutionRetries.current.add(failed.id);
    void startStage(detail.id, "resolve_missing_information", {
      retry_run_id: failed.id,
      style_ids: failed.request?.style_ids,
    });
  }, [activeRun?.id, activeRun?.status, detail, submitting]);
  const kpis = workspace ? [
    { label: "New styles", value: workspace.summary.new_styles, icon: Clock3, view: "incoming" as const },
    { label: "Blocked", value: workspace.summary.blocked_styles, icon: AlertCircle, view: "needs_attention" as const },
    { label: "Awaiting approval", value: workspace.summary.awaiting_approval, icon: PackageSearch, view: "ready_published" as const },
    { label: "Published", value: workspace.summary.published, icon: CheckCircle2, view: "ready_published" as const },
  ] : [];

  if (loading && !workspace) return <CollectionSkeleton name="Listing" />;
  if (error && !workspace) return <div className="grid h-full place-items-center bg-dark-bg p-6 text-center"><div><AlertCircle className="mx-auto mb-2 text-rose-400" /><p className="text-sm font-semibold text-dark-text">Listing workspace unavailable</p><p className="mt-1 text-xs text-dark-text3">{error}</p><button type="button" onClick={() => void load()} className="btn-secondary mt-4"><RefreshCw size={13} />Retry</button></div></div>;

  const selectedIndex = sortedBatches.findIndex(batch => batch.id === selectedId);
  const intakeNeedsFile = (sourceType === "upload" || sourceType === "inventory" || sourceType === "image") && sourceInputMode === "browse";
  const imagePreview = sourceType === "image" ? (sourceInputMode === "browse" ? localImagePreview : directGoogleDriveUrl(sourceReference)) : "";
  const statuses = [...new Set(allBatches.map(batch => batch.status))].sort();
  const storeOptions = [...new Set(allBatches.flatMap(batch => batch.target_stores))].sort();
  const vendorOptions = [...new Set(allBatches.map(batch => batch.vendor).filter(Boolean))].sort();
  const ownerOptions = [...new Set(allBatches.map(batch => batch.owner || "Unassigned"))].sort();
  const clearFilters = () => { setSearch(""); setStatusFilter(""); setStoreFilter(""); setVendorFilter(""); setOwnerFilter(""); setDateFrom(""); setDateTo(""); setTimeWindowValue(""); };
  const hasActiveFilters = Boolean(search || statusFilter || storeFilter || vendorFilter || ownerFilter || dateFrom || dateTo);
  const pageCount = Math.max(1, Math.ceil(sortedBatches.length / pageSize));
  const currentPage = Math.min(tablePage, pageCount);
  const pagedBatches = sortedBatches.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const setTimeWindow = (days: string) => {
    setTimeWindowValue(days);
    if (!days) { setDateFrom(""); setDateTo(""); return; }
    const end = new Date(); const start = new Date(); start.setDate(start.getDate() - Number(days) + 1);
    setDateFrom(start.toISOString().slice(0, 10)); setDateTo(end.toISOString().slice(0, 10));
  };
  const batchDetail = (view: DetailView) => <BatchDetail view={view} batch={detail || selected || null} activeRun={activeRun && activeRun.batch_id === (detail || selected)?.id && stageView(activeRun.stage) === view ? activeRun : null} loading={detailLoading} error={(actionView === view ? actionError : "") || (view === "results" ? detailError : "")} actionStatus={actionView === view ? actionStatus : ""} disabled={submitting || Boolean(activeRun && ACTIVE_RUN_STATUSES.has(activeRun.status))} onStartStage={startStage} onUpdateStyle={updateStyle} onReviewPlan={reviewPlan} onDownloadLineSheet={downloadLineSheet} onDownloadInventoryDiscovery={downloadInventoryDiscovery} onPromoteInventoryCandidates={promoteInventoryCandidates} onSyncSources={syncSources} onDownloadSource={downloadSource} onAddSource={addBatchSource} />;
  return <div className={`flex h-full min-h-0 flex-col overflow-hidden bg-dark-bg text-dark-text ${embedded ? "p-0" : "px-4 py-4"}`}>
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1800px] flex-col gap-3">
      <header className="flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <PanelTitle className="truncate text-xl font-bold">{title}</PanelTitle>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px] text-dark-text2">
            {['Batch table', 'Vendor intake', 'Publication status', 'Live data'].map(label => <span key={label} className="rounded-full border border-dark-border bg-dark-bg2 px-2.5 py-1">{label}</span>)}
          </div>
        </div>
        <FilterToolbar updatedAt={workspace?.updated_at}
          columns={<FiltersColumnsDropdown config={{ columns: DEFAULT_COLUMNS.map(column => COLUMN_LABELS[column]), visibleColumns: visibleColumns.map(column => COLUMN_LABELS[column]), onToggleColumn: label => { const column = DEFAULT_COLUMNS.find(item => COLUMN_LABELS[item] === label); if (column) changeColumns(visibleColumns.includes(column) ? visibleColumns.filter(item => item !== column) : [...visibleColumns, column]); }, onShowAll: () => changeColumns(DEFAULT_COLUMNS) }} />}
          {...calendarDateFilters(dateFrom, dateTo, (start, end) => { setDateFrom(start); setDateTo(end); setTimeWindowValue(""); setTablePage(1); }, { allowAll: true })}
          actions={<button type="button" onClick={() => setIntakeOpen(true)} className="btn-primary h-9"><FilePlus2 size={13} />Add vendor intake</button>}
          exportAction={<button type="button" onClick={exportBatches} className="btn-secondary h-9"><Download size={13} />Export CSV</button>}
          beforeRefresh={!embedded && <CustomizeViewButton onClick={() => setCustomizeOpen(true)} />}
          refresh={{ onRefresh: () => load(), refreshing: loading }}
        />
      </header>

      <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-dark-border" aria-label="Listing views">
        {VIEWS.map(item => <button key={item.id} type="button" onClick={() => openView(item.id)} aria-current={view === item.id ? "page" : undefined} className={`whitespace-nowrap rounded-t-lg border px-4 py-2.5 text-xs font-semibold ${view === item.id ? "border-dark-border border-b-dark-bg bg-dark-bg2 text-dark-text" : "border-transparent text-dark-text3 hover:text-dark-text"}`}>{item.label}<span className="ml-1.5 text-[10px] text-dark-text3">{item.id === "all" ? allBatches.length : workspace?.views[item.id]?.length || 0}</span></button>)}
      </nav>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <label className="relative w-[275px] max-sm:w-full"><Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input value={search} onChange={event => setSearch(event.target.value)} aria-label="Search listing batches" placeholder="Search vendor, owner, status..." className="input-field h-10 w-full pl-8" /></label>
        <CustomDropdown ariaLabel="Filter by status" className="min-w-40" value={statusFilter} onChange={setStatusFilter} options={[{ value: "", label: "All Status" }, ...statuses.map(value => ({ value, label: value.replaceAll("_", " ") }))]} />
        <CustomDropdown ariaLabel="Filter by store" className="min-w-40" value={storeFilter} onChange={setStoreFilter} options={[{ value: "", label: "All Stores" }, ...storeOptions.map(value => ({ value, label: value }))]} />
        <CustomDropdown ariaLabel="Filter by vendor" className="min-w-40" value={vendorFilter} onChange={setVendorFilter} options={[{ value: "", label: "All Vendors" }, ...vendorOptions.map(value => ({ value, label: value }))]} />
        <CustomDropdown ariaLabel="Filter by owner" className="min-w-40" value={ownerFilter} onChange={setOwnerFilter} options={[{ value: "", label: "All Owners" }, ...ownerOptions.map(value => ({ value, label: value }))]} />
        {hasActiveFilters && <button type="button" onClick={clearFilters} className="h-10 px-2 text-[11px] font-semibold text-rose-500">Clear</button>}
      </div>

      {error && <div role="alert" className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"><AlertCircle size={14} />{error}</div>}

      {actionError && <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{actionError}</p>}
      {!actionError && (progressRun
        ? <ViktorProgress run={progressRun} runs={progressRuns} />
        : actionStatus ? <p role="status" aria-live="polite" className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-700 dark:text-indigo-200">{actionStatus}</p> : null)}

      <section className="grid shrink-0 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Listing summary">
        {kpis.map(item => <button key={item.label} type="button" onClick={() => openView(item.view)} className={`rounded-xl border bg-white p-4 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md dark:bg-dark-bg2 ${view === item.view ? "border-indigo-300 ring-1 ring-indigo-200 dark:border-indigo-500/40 dark:ring-indigo-500/20" : "border-slate-200 dark:border-dark-border"}`}>
          <div className="text-[11px] text-dark-text3">{item.label}</div>
          <div className="mt-1 text-2xl font-bold">{item.value.toLocaleString()}</div>
        </button>)}
      </section>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
        <BatchTable batches={pagedBatches} columns={visibleColumns} sortColumn={sortColumn} sortDirection={sortDirection} onSort={changeSort} onOpen={openBatch} owners={ownerOptions} savingOwner={savingOwner} onOwnerChange={saveOwner} selectedRowIds={selectedRowIds} onToggleSelectAll={() => setSelectedRowIds(selectedRowIds.length === pagedBatches.length ? [] : pagedBatches.map(batch => batch.id))} onToggleSelectRow={rowId => setSelectedRowIds(current => current.includes(rowId) ? current.filter(id => id !== rowId) : [...current, rowId])} />
        <ProductTablePagination page={currentPage} totalPages={pageCount} pageSize={pageSize} totalCount={sortedBatches.length} noun="batches" pageSizeOptions={[25, 50, 100]} onPageChange={setTablePage} onPageSizeChange={size => { setPageSize(size); setTablePage(1); }} />
      </div>
    </div>
    {intakeOpen && <WorkfolioRecordModal pageId={pageId} rowId="new-listing-intake" title="Check a source" contextLabel="Source check" tabTitle={`listing-intake:${pageId}`} onClose={() => setIntakeOpen(false)} footerContent={<><button type="button" onClick={() => setIntakeOpen(false)} className="btn-secondary">Close</button><button type="submit" form="listing-intake-form" disabled={!vendor.trim() || (intakeNeedsFile ? !sourceFile : !sourceReference.trim()) || !stores.length || submitting} className="btn-primary disabled:opacity-50">{submitting ? <RefreshCw size={13} className="animate-spin" /> : <FilePlus2 size={13} />}{submitting ? "Starting check…" : "Start check"}</button></>}>
      <form id="listing-intake-form" onSubmit={submitIntake} className="mx-auto w-full max-w-6xl p-1">
        <fieldset disabled={submitting} className="space-y-4">
          {submitting && actionStatus && <div role="status" aria-live="polite" className="flex items-center gap-2 rounded-xl border border-indigo-500/25 bg-indigo-500/10 px-4 py-3 text-xs font-semibold text-indigo-700 dark:text-indigo-200"><RefreshCw size={14} className="animate-spin" />{actionStatus}</div>}
          {actionError && <div role="alert" className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-600 dark:text-rose-300"><AlertCircle size={14} />{actionError}</div>}

          <section className="rounded-xl border border-dark-border bg-dark-bg2 p-4 sm:p-5">
            <div className="flex items-start gap-3 border-b border-dark-border pb-4"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"><FilePlus2 size={16} /></span><div><h2 className="text-sm font-semibold">1. Add the source</h2><p className="mt-0.5 text-xs text-dark-text3">Tell us the vendor and where their product information is.</p></div></div>
            <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <label className="text-xs text-dark-text2"><span className="mb-1.5 block font-semibold">Vendor</span><input required maxLength={300} value={vendor} onChange={event => setVendor(event.target.value)} placeholder="Vendor name" className="input-field h-10 w-full" /></label>
              <label className="text-xs text-dark-text2"><span className="mb-1.5 block font-semibold">Where is the source?</span><select value={sourceType} onChange={event => { setSourceType(event.target.value as ListingSourceType); setSourceFile(null); setSourceReference(""); setSourceInputMode("browse"); setImagePreviewFailed(false); }} className="input-field h-10 w-full">{SOURCE_TYPES.map(source => <option key={source.id} value={source.id}>{source.label}</option>)}</select></label>
              {(sourceType === "upload" || sourceType === "image") ? (
                <div className="text-xs text-dark-text2">
                  <span className="mb-1.5 block font-semibold">How will you add the source?</span>
                  <div className="flex h-10 rounded-lg border border-dark-border bg-dark-bg3 p-1">
                    <button
                      type="button"
                      onClick={() => { setSourceInputMode("browse"); setSourceReference(""); setImagePreviewFailed(false); }}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 font-semibold transition-colors ${sourceInputMode === "browse" ? "bg-indigo-600 text-white shadow-sm" : "text-dark-text3 hover:text-dark-text"}`}
                    >
                      <Upload size={13} />Browse
                    </button>
                    <button
                      type="button"
                      onClick={() => { setSourceInputMode("link"); setSourceFile(null); setImagePreviewFailed(false); }}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 font-semibold transition-colors ${sourceInputMode === "link" ? "bg-indigo-600 text-white shadow-sm" : "text-dark-text3 hover:text-dark-text"}`}
                    >
                      <Link2 size={13} />Add link
                    </button>
                  </div>
                </div>
              ) : null}
              {intakeNeedsFile ? (
                <div className="md:col-span-2 xl:col-span-3">
                  <FilePickerField
                    label={sourceType === "image" ? "Choose the image file" : "Choose the source file"}
                    helper={sourceType === "image" ? "PNG, JPG, or WebP · maximum 25 MB" : "CSV, Excel, or PDF · maximum 25 MB"}
                    accept={sourceType === "image" ? ".png,.jpg,.jpeg,.webp" : ".csv,.xls,.xlsx,.pdf"}
                    files={sourceFile ? [sourceFile] : []}
                    onChange={files => { setSourceFile(files[0] || null); setImagePreviewFailed(false); }}
                    onRemove={() => { setSourceFile(null); setImagePreviewFailed(false); }}
                  />
                </div>
              ) : (
                <div className={sourceType === "freshdesk" ? "md:col-span-2 xl:col-span-1" : "md:col-span-2 xl:col-span-3"}>
                  <label className="text-xs text-dark-text2">
                    <span className="mb-1.5 block font-semibold">
                      {sourceType === "image"
                        ? "Google Drive image link"
                        : sourceType === "freshdesk"
                          ? "Freshdesk ticket number"
                          : "Google Sheet or Google Drive file link"}
                    </span>
                    <input
                      required
                      type={sourceType === "freshdesk" ? "text" : "url"}
                      maxLength={sourceType === "freshdesk" ? 500 : 4000}
                      value={sourceReference}
                      onChange={event => { setSourceReference(event.target.value); setImagePreviewFailed(false); }}
                      placeholder={
                        sourceType === "image"
                          ? "https://drive.google.com/file/d/.../view"
                          : sourceType === "freshdesk"
                            ? "Paste the ticket number"
                            : "https://docs.google.com/spreadsheets/d/... or Google Drive file link"
                      }
                      className="input-field h-10 w-full"
                    />
                    <span className="mt-1 block text-[10px] text-dark-text3">
                      {sourceType === "image"
                        ? "Make sure anyone with the link can view the image."
                        : sourceType === "upload"
                          ? "Make sure 'Anyone with the link can view' is enabled in Google Sheets/Drive so Viktor can read the file."
                          : ""}
                    </span>
                  </label>
                  {sourceType === "upload" && sourceReference.trim() && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {isGoogleSheetUrl(sourceReference) && (
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                          <CheckCircle2 size={13} />
                          Google Sheet detected · Viktor will automatically import table rows
                        </span>
                      )}
                      {isGoogleDriveUrl(sourceReference) && !isGoogleSheetUrl(sourceReference) && (
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">
                          <CheckCircle2 size={13} />
                          Google Drive file detected
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
              {sourceType === "image" && (
                <div className="md:col-span-2 xl:col-span-3">
                  <div className="flex min-h-36 items-center justify-center overflow-hidden rounded-xl border border-dashed border-dark-border bg-dark-bg3 p-3">
                    {imagePreview && !imagePreviewFailed ? (
                      <img src={imagePreview} alt="Selected product preview" className="max-h-60 max-w-full rounded-lg object-contain shadow-sm" onError={() => setImagePreviewFailed(true)} />
                    ) : (
                      <div className="text-center text-xs text-dark-text3">
                        <ImageIcon size={22} className="mx-auto mb-2 text-dark-text3" />
                        {imagePreviewFailed
                          ? "The image could not be previewed. Confirm the Drive file is public."
                          : sourceInputMode === "browse"
                            ? "Choose an image file to preview it here."
                            : "Paste a public Google Drive image link to preview it here."}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>

          <section className="grid gap-4 rounded-xl border border-dark-border bg-dark-bg2 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,0.75fr)]">
            <div><div className="mb-3"><h2 className="text-sm font-semibold">Add another file <span className="font-normal text-dark-text3">(optional)</span></h2><p className="mt-0.5 text-xs text-dark-text3">Add any other file or photo that helps Viktor understand the products.</p></div><FilePickerField label="Extra files" helper="CSV, Excel, PDF, PNG, JPG, or WebP · maximum 25 MB each" accept=".csv,.xls,.xlsx,.pdf,.png,.jpg,.jpeg,.webp" multiple files={supportingFiles} onChange={files => setSupportingFiles(current => [...current, ...files])} onRemove={index => setSupportingFiles(current => current.filter((_, fileIndex) => fileIndex !== index))} /></div>
            <fieldset className="min-w-0"><legend className="text-sm font-semibold">2. Choose the store</legend><p className="mt-0.5 text-xs text-dark-text3">Viktor will check the products in these stores.</p><div className="mt-3 flex flex-wrap gap-2">{STORES.map(store => <label key={store.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${stores.includes(store.id) ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-200" : "border-dark-border text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}><input type="checkbox" checked={stores.includes(store.id)} onChange={event => setStores(current => event.target.checked ? [...current, store.id] : current.filter(id => id !== store.id))} className="accent-indigo-500" />{store.label}</label>)}</div></fieldset>
          </section>
        </fieldset>
      </form>
    </WorkfolioRecordModal>}
    {customizeOpen && <WorkfolioRecordModal pageId={pageId} rowId="listing-columns" title="Customize view" contextLabel="Listing table" tabTitle={`listing-columns:${pageId}`} onClose={() => setCustomizeOpen(false)}>
      <section className="p-5"><div className="flex items-center justify-between gap-3"><FiltersColumnsDropdown config={{ columns: DEFAULT_COLUMNS.map(column => COLUMN_LABELS[column]), visibleColumns: visibleColumns.map(column => COLUMN_LABELS[column]), onToggleColumn: label => { const column = DEFAULT_COLUMNS.find(item => COLUMN_LABELS[item] === label); if (column) changeColumns(visibleColumns.includes(column) ? visibleColumns.filter(item => item !== column) : [...visibleColumns, column]); }, onReset: () => changeColumns(DEFAULT_COLUMNS), onShowAll: () => changeColumns(DEFAULT_COLUMNS) }} /><button type="button" onClick={() => setCustomizeOpen(false)} className="btn-primary">Done</button></div></section>
    </WorkfolioRecordModal>}
    {detailOpen && selected && <WorkfolioRecordModal pageId={pageId} rowId={selected.id} title={selected.vendor || "Vendor not recorded"} contextLabel="Source result" tabTitle={`listing-batch:${pageId}`} showOverview={false} initialTabId={detailTab} extraTabs={[{ id: "results", label: "Shopify check results", content: batchDetail("results") }, { id: "drafts", label: "Draft products", badge: <span className="rounded-full bg-slate-200 px-1.5 py-0.5 text-[9px] text-slate-600 dark:bg-dark-bg3 dark:text-dark-text2">{(detail || selected).missing_count || 0}</span>, content: batchDetail("drafts") }, { id: "publish", label: "Publish to Shopify", badge: <span className="rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-700 dark:text-emerald-300">{(detail || selected).ready_count || 0}</span>, content: batchDetail("publish") }]} onClose={() => setDetailOpen(false)} rowPosition={selectedIndex + 1} rowCount={sortedBatches.length} onPreviousRow={selectedIndex > 0 ? () => setSelectedId(sortedBatches[selectedIndex - 1].id) : undefined} onNextRow={selectedIndex >= 0 && selectedIndex < sortedBatches.length - 1 ? () => setSelectedId(sortedBatches[selectedIndex + 1].id) : undefined} />}
  </div>;
}

function BatchTable({ batches, columns, sortColumn, sortDirection, onSort, onOpen, owners, savingOwner, onOwnerChange, selectedRowIds, onToggleSelectAll, onToggleSelectRow }: { batches: ListingBatch[]; columns: BatchColumn[]; sortColumn: BatchColumn; sortDirection: "asc" | "desc"; onSort: (column: BatchColumn) => void; onOpen: (batchId: string) => void; owners: string[]; savingOwner: string; onOwnerChange: (batchId: string, owner: string) => void; selectedRowIds: string[]; onToggleSelectAll: () => void; onToggleSelectRow: (rowId: string) => void }) {
  const headerFor = (column: BatchColumn) => COLUMN_LABELS[column];
  const headers = columns.map(headerFor);
  const columnByHeader = Object.fromEntries(columns.map(column => [headerFor(column), column])) as Record<string, BatchColumn>;
  const valueFor = (batch: ListingBatch, column: BatchColumn) => {
    if (column === "vendor") return batch.vendor || "Vendor not recorded";
    if (column === "status") return batch.status.replaceAll("_", " ").replace(/\b\w/g, letter => letter.toUpperCase());
    if (column === "owner") return batch.owner || "Unassigned";
    if (column === "stores") return batch.target_stores.length ? batch.target_stores.join(", ") : "—";
    if (column === "sources") return batch.source_count.toLocaleString();
    if (column === "styles") return batch.style_count.toLocaleString();
    if (column === "variants") return batch.variant_count.toLocaleString();
    if (column === "received") return batch.received_at ? new Date(batch.received_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—";
    return batch.next_action || "Not assigned";
  };
  const rows = batches.map(batch => ({ _row_id: batch.id, _owner: batch.owner || "", ...Object.fromEntries(columns.map(column => [headerFor(column), valueFor(batch, column)])) }));
  return <section className="min-h-0 flex-1 overflow-hidden [&_tbody>tr:nth-child(even)>td]:!bg-slate-50 dark:[&_tbody>tr:nth-child(even)>td]:!bg-dark-bg3/40" aria-label="Listing batches">
    <CustomDataTable
      storageKey="listing-source-checks"
      headers={headers}
      rows={rows}
      visibleColumns={Object.fromEntries(headers.map(header => [header, true]))}
      sortCol={headerFor(sortColumn)}
      sortDir={sortDirection}
      onSort={header => onSort(columnByHeader[header])}
      onRowClick={row => onOpen(row._row_id)}
      selectedRowIds={selectedRowIds}
      onToggleSelectAll={onToggleSelectAll}
      onToggleSelectRow={onToggleSelectRow}
      showSelection
      productChrome
      typography="inventory"
      headerPills
      stickyColumnCount={1}
      columnWidths={{ Vendor: 180, Status: 180, Owner: 160, Stores: 190, Sources: 100, Styles: 100, Variants: 110, Received: 180, "Next action": 240 }}
      renderCell={(value, header, row) => {
        if (header === "Vendor") return <span className="font-semibold text-indigo-700 dark:text-indigo-300">{value}</span>;
        if (header === "Owner") return <select value={row._owner || ""} disabled={savingOwner === row._row_id} onChange={event => onOwnerChange(row._row_id, event.target.value)} onClick={event => event.stopPropagation()} aria-label={`Owner for ${row.Vendor}`} className="input-field h-9 w-full min-w-0 text-xs"><option value="">Unassigned</option>{owners.filter(owner => owner !== "Unassigned").map(owner => <option key={owner}>{owner}</option>)}</select>;
        if (header === "Stores") { const stores = value.split(", ").filter(Boolean); return <span>{stores[0] || "—"}{stores.length > 1 && <span className="ml-1 rounded-full border border-dark-border bg-dark-bg3 px-1.5 py-0.5 text-[9px] text-dark-text3">+{stores.length - 1}</span>}</span>; }
        if (header !== "Status") return undefined;
        return <span className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-[10px] font-semibold ${batchStatusTone(value.replaceAll(" ", "_"))}`}>{value}</span>;
      }}
    />
  </section>;
}

function ViktorProgress({ run, runs }: { run: ListingRun; runs: ListingRun[] }) {
  const currentIndex = Math.max(0, VIKTOR_STAGES.findIndex(stage => stage.id === run.stage));
  const latestByStage = new Map<ListingRunStage, ListingRun>();
  for (const item of runs) if (!latestByStage.has(item.stage)) latestByStage.set(item.stage, item);
  latestByStage.set(run.stage, run);
  const active = ACTIVE_RUN_STATUSES.has(run.status);

  return <section role="status" aria-live="polite" aria-label={`Viktor checking progress: ${VIKTOR_STAGES[currentIndex].label}`} className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 px-4 py-3">
    <div className="flex items-center gap-2 text-sm font-semibold text-indigo-700 dark:text-indigo-200"><RefreshCw size={14} className="animate-spin" />Viktor is checking your source</div>
    <p className="mt-1 text-xs text-dark-text2">Current step: {VIKTOR_STAGES[currentIndex].label}</p>
    <div className="grid grid-cols-2 gap-1 sm:grid-cols-4 lg:grid-cols-8" aria-label="Checking steps">
      {VIKTOR_STAGES.map((stage, index) => {
        const stageRun = latestByStage.get(stage.id);
        const stageActive = stage.id === run.stage && active;
        const stageComplete = stageRun?.status === "completed";
        const stageAttention = Boolean(stageRun && !stageActive && !stageComplete && /fail|review|partial|cancel|timeout|action/i.test(`${stageRun.status} ${stageRun.provider_status}`));
        return <div key={stage.id} title={stage.label} className="min-w-0">
          <div className={`h-1.5 rounded-full ${stageActive ? "animate-pulse bg-indigo-500" : stageComplete ? "bg-emerald-500" : stageAttention ? "bg-amber-500" : "bg-dark-border"}`} />
          <span className={`mt-1 hidden truncate text-[9px] xl:block ${index === currentIndex ? "font-semibold text-dark-text" : "text-dark-text3"}`}>{stage.label}</span>
        </div>;
      })}
    </div>
    <p className="mt-3 text-[11px] text-dark-text3">You can close this window. Viktor will continue in the background, and this result will update automatically.</p>
  </section>;
}


type BatchDetailProps = {
  view: "results" | "drafts" | "publish";
  batch: ListingBatch | null;
  activeRun?: ListingRun | null;
  loading: boolean;
  error: string;
  actionStatus: string;
  disabled: boolean;
  onOpenModal?: (batch: ListingBatch) => void;
  onStartStage: (batchId: string, stage: ListingAuditStage, options?: { style_ids?: string[]; retry_run_id?: string; plan_hash?: string }) => Promise<void>;
  onUpdateStyle: (batchId: string, styleId: string, payload: ListingStyleUpdate) => Promise<void>;
  onReviewPlan: (batchId: string, planHash: string, decision: "approve" | "reject", styleIds?: string[], reason?: string) => Promise<void>;
  onDownloadLineSheet: (batchId: string) => Promise<void>;
  onDownloadInventoryDiscovery: (batchId: string) => Promise<void>;
  onPromoteInventoryCandidates: (batchId: string, candidateIds: string[]) => Promise<void>;
  onSyncSources: (batchId: string) => Promise<void>;
  onDownloadSource: (batchId: string, source: ListingSource) => Promise<void>;
  onAddSource: (batchId: string, file: File) => Promise<void>;
};

function BatchDetail({ view, batch, activeRun, loading, error, actionStatus, disabled, onStartStage, onUpdateStyle, onReviewPlan, onDownloadLineSheet, onDownloadInventoryDiscovery, onPromoteInventoryCandidates, onSyncSources, onDownloadSource, onAddSource }: BatchDetailProps) {
  const [rejectReason, setRejectReason] = useState("");
  const [selectedCandidates, setSelectedCandidates] = useState<string[]>([]);
  const [candidateFilter, setCandidateFilter] = useState("all");
  const [publishConfirm, setPublishConfirm] = useState(false);
  useEffect(() => {
    const available = new Set((batch?.inventory_candidates || []).filter(item => item.match_status === "listing_opportunity" && !item.promoted_style_id).map(item => item.id));
    setSelectedCandidates(current => current.filter(id => available.has(id)));
  }, [batch?.id, batch?.inventory_candidates]);
  useEffect(() => setPublishConfirm(false), [batch?.id]);
  if (!batch) return <aside className="grid min-h-64 place-items-center rounded-xl border border-dark-border bg-dark-bg2 p-6 text-center text-xs text-dark-text3">Select a batch to inspect its server-provided details.</aside>;
  const canPreflight = ["line_sheet_ready", "needs_attention"].includes(batch.status) && batch.ready_count > 0;
  const canExtract = batch.status === "sources_collected" || (
    batch.status === "needs_attention" && !batch.styles?.length && Boolean(batch.sources?.some(source => source.url))
  );
  const runs = batch.runs || [];
  const latestAction = runs.map(requiresAction).find(Boolean);
  const inventoryCandidates = batch.inventory_candidates || [];
  const initialInventory = !batch.styles?.length && (batch.sources?.some(source => source.source_type === "inventory") || runs.some(run => run.stage === "extract_line_sheet" && /review|action/i.test(`${run.status} ${run.provider_status}`)));
  const localPending = inventoryCandidates.filter(item => item.match_status === "pending").length;
  const localFailed = inventoryCandidates.filter(item => item.match_status === "lookup_failed").length;
  const discoveryRemaining = (batch.inventory_summary?.pending ?? localPending) + (batch.inventory_summary?.lookup_failed ?? localFailed);
  const hasInventoryDiscovery = Boolean(batch.inventory_summary?.total || batch.inventory_count || inventoryCandidates.length);
  const canDiscover = (initialInventory && !hasInventoryDiscovery) || (hasInventoryDiscovery && discoveryRemaining > 0);
  const plan = runs.find(run => run.stage === "prepare_listing_plan" && run.batch_revision === batch.revision && run.plan_hash);
  const execution = runs.find(run => run.stage === "execute_listing" && run.batch_revision === batch.revision);
  const verification = runs.find(run => run.stage === "verify_live" && run.batch_revision === batch.revision);
  const canPrepare = runs.some(run => run.stage === "shopify_preflight" && run.batch_revision === batch.revision && run.status === "completed") && !plan;
  const canExecute = plan?.approval_status === "approved" && !execution;
  const canVerify = Boolean(execution && ["completed", "partial"].includes(execution.status) && !verification);
  const canRetry = Boolean(execution && ["partial", "failed"].includes(execution.status) && execution.result?.result_json?.retryable_failures?.length);
  const canRetryVerification = Boolean(verification && ["partial", "failed"].includes(verification.status) && verification.result?.result_json?.retryable_failures?.length);
  const plannedStyles = (batch.styles || []).filter(style => style.proposed_actions.length > 0);
  const plannedActions = plannedStyles.flatMap(style => style.proposed_actions.map(action => ({ style, action })));
  const readyStyles = (batch.styles || []).filter(style => READY_STYLE_STATUSES.has(style.status));
  const draftStyles = (batch.styles || []).filter(style => !READY_STYLE_STATUSES.has(style.status));
  const runningRun = activeRun && ACTIVE_RUN_STATUSES.has(activeRun.status) ? activeRun : runs.find(run => ACTIVE_RUN_STATUSES.has(run.status) && stageView(run.stage) === view);
  const resolveRun = runs.find(run => run.stage === "resolve_missing_information");
  const resolvePrompt = resolveRun && !resolveRun.result?.contract_error ? requiresAction(resolveRun) : "";
  const latestRun = runs[0];
  const invalidRun = latestRun?.stage !== "resolve_missing_information" && latestRun?.status === "needs_review" && typeof latestRun.result?.contract_error === "string" ? latestRun : undefined;
  const retryStage = invalidRun && VIKTOR_STAGES.some(stage => stage.id === invalidRun.stage)
    ? invalidRun.stage as ListingAuditStage
    : batch.status === "received" && !runs.length ? "collect_sources" : null;
  const resultStatus = runningRun ? "Viktor is checking" : retryStage ? "Needs your help" : hasInventoryDiscovery ? "Results available" : friendlyStatus(batch.status);
  const resultMessage = resultStatus === "Results available"
    ? discoveryRemaining > 0 ? `Viktor saved this group of results. ${discoveryRemaining.toLocaleString()} SKUs are still waiting to be checked.` : "Viktor finished checking the inventory source."
    : resultStatus === "Check complete"
    ? "Viktor finished checking this source. Review the products below."
    : resultStatus === "Needs your help"
      ? retryStage ? hasInventoryDiscovery ? "Viktor could not finish the latest group. Completed results are still shown below, and you can try this group again." : "Viktor could not finish this check. Your source is saved, so you can try again." : batch.next_action || latestAction || "Some product information could not be confirmed. Review what is needed below."
      : resultStatus === "Viktor is checking"
        ? "Viktor is reading the source and checking the selected stores."
        : "This source is waiting for Viktor to begin checking it.";
  if (view === "drafts" || view === "publish") return <div className="space-y-4">
    {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-600 dark:text-rose-300"><AlertCircle size={14} className="mt-0.5 shrink-0" /><span>{error}</span></div>}
    {!error && runningRun && <ViktorProgress run={runningRun} runs={runs.some(run => run.id === runningRun.id) ? runs : [runningRun, ...runs]} />}
    {!error && !runningRun && actionStatus && <div role="status" aria-live="polite" className="rounded-xl border border-indigo-500/25 bg-indigo-500/10 px-4 py-3 text-xs text-indigo-700 dark:text-indigo-200">{actionStatus}</div>}
    {!error && !runningRun && view === "drafts" && resolvePrompt && <div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3"><p className="text-xs font-bold text-amber-700 dark:text-amber-300">Viktor needs more information</p><p className="mt-1 text-xs text-dark-text2">{resolvePrompt}</p></div>}
    <section className="rounded-xl border border-dark-border bg-dark-bg2 px-5">
    {view === "drafts" && <>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dark-border py-4"><div><h3 className="text-xs font-bold">Draft products</h3><p className="mt-1 text-[10px] text-dark-text3">Open a product to add or correct its details. Completed products move to Publish to Shopify automatically.</p></div>{draftStyles.length ? <button type="button" disabled={disabled} onClick={() => void onDownloadLineSheet(batch.id)} className="btn-secondary disabled:opacity-50"><Download size={13} />Download results</button> : null}</div>
    <section className="border-b border-dark-border py-4">{draftStyles.length ? <div className="space-y-3">
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
        <div className="overflow-x-auto">
          <ColorableTable id="ListingCustomTemplatePage-1"><table className="w-full min-w-[760px] text-left text-xs">
            <thead className="bg-dark-bg2 text-[10px] uppercase tracking-wide text-slate-500 dark:text-dark-text3"><tr>
              <th className="px-2 py-2.5">Product</th><th className="px-2 py-2.5">SKU</th><th className="px-2 py-2.5">Result</th><th className="px-2 py-2.5">Missing details</th><th className="px-2 py-2.5 text-right">Action</th>
            </tr></thead>
            <tbody>{draftStyles.map(style => <StyleCard key={style.id} batch={batch} style={style} disabled={disabled} onSave={onUpdateStyle} />)}</tbody>
          </table></ColorableTable>
        </div>
      </div>
    </div> : <p className="text-xs text-dark-text3">{loading ? "Viktor is checking the source..." : readyStyles.length ? "All completed products moved to Publish to Shopify." : runs.length ? latestAction || "No products were found in this source." : "Viktor has not started checking this source yet."}</p>}</section>
    </>}
    {view === "publish" && (batch.styles?.length ? <section className="py-4">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-xs font-bold">Publish to Shopify</h3><p className="mt-1 text-[10px] text-dark-text3">Viktor checks the store and prepares an exact plan first. Nothing is published until you approve the plan and confirm the final publish action.</p></div><span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-semibold text-slate-600 dark:bg-dark-bg3 dark:text-dark-text2">{batch.ready_count} ready</span></div>
      {readyStyles.length ? <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2"><div className="border-b border-slate-200 px-3 py-2 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:border-dark-border dark:text-dark-text3">Ready products</div><div className="overflow-x-auto"><ColorableTable id="ListingCustomTemplatePage-2"><table className="w-full min-w-[760px] text-left text-xs"><thead className="bg-dark-bg2 text-[10px] uppercase tracking-wide text-slate-500 dark:text-dark-text3"><tr><th className="px-2 py-2.5">Product</th><th className="px-2 py-2.5">SKU</th><th className="px-2 py-2.5">Result</th><th className="px-2 py-2.5">Details</th><th className="px-2 py-2.5 text-right">Action</th></tr></thead><tbody>{readyStyles.map(style => <StyleCard key={style.id} batch={batch} style={style} disabled={disabled} onSave={onUpdateStyle} />)}</tbody></table></ColorableTable></div></div> : <div className="mt-4 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">Complete and save every required product detail before publishing.</div>}
      <div className="mt-3 space-y-3">
        {canPreflight && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-3"><div><p className="text-xs font-semibold">Step 1: Check Shopify</p><p className="mt-1 text-[10px] text-dark-text3">Read-only duplicate and product check. Shopify will not be changed.</p></div><button type="button" disabled={disabled} onClick={() => void onStartStage(batch.id, "shopify_preflight")} className="btn-secondary shrink-0 disabled:opacity-50"><PackageSearch size={13} />Check ready products</button></div>}
        {canPrepare && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-3"><div><p className="text-xs font-semibold">Step 2: Prepare the listing plan</p><p className="mt-1 text-[10px] text-dark-text3">Viktor will describe the exact products and stores it proposes to change.</p></div><button type="button" disabled={disabled} onClick={() => void onStartStage(batch.id, "prepare_listing_plan")} className="btn-secondary shrink-0 disabled:opacity-50"><FilePlus2 size={13} />Prepare listing plan</button></div>}
        {plan && plan.approval_status !== "approved" && <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-semibold">Step 3: Review and approve</p><p className="mt-1 text-[10px] text-dark-text3">{plannedStyles.length} product{plannedStyles.length === 1 ? "" : "s"} and {plannedActions.length} Shopify action{plannedActions.length === 1 ? "" : "s"} are ready for approval.</p></div><button type="button" disabled={disabled || !plannedActions.length || !plan.plan_hash} onClick={() => void onReviewPlan(batch.id, plan.plan_hash!, "approve", plannedStyles.map(style => style.id))} className="btn-primary shrink-0 disabled:opacity-50"><CheckCircle2 size={13} />Approve listing plan</button></div>{plannedActions.length > 0 && <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">{plannedActions.map(({ style, action }, index) => <li key={`${style.id}-${action.store}-${action.action}-${index}`} className="rounded-lg bg-white/70 px-3 py-2 text-[10px] text-dark-text2 dark:bg-dark-bg3"><span className="font-semibold text-dark-text">{style.style_number || style.title || style.variants[0]?.sku || "Product"}</span><span className="mx-1 text-dark-text3">•</span>{String(action.action || "Shopify change").replaceAll("_", " ")} in {String(action.store || style.target_store || "selected store").toUpperCase()}</li>)}</ul>}</div>}
        {(canExecute || canRetry) && !publishConfirm && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/25 bg-rose-500/5 p-3"><div><p className="text-xs font-semibold">Step 4: Publish approved products</p><p className="mt-1 text-[10px] text-dark-text3">This step changes Shopify. Only the approved products, stores, and actions will be sent.</p></div><button type="button" disabled={disabled} onClick={() => setPublishConfirm(true)} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-[11px] font-bold text-white hover:bg-rose-700 disabled:opacity-50"><Upload size={13} />{canRetry ? "Retry failed publish" : "Publish to Shopify"}</button></div>}
        {(canExecute || canRetry) && publishConfirm && <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4"><p className="text-xs font-bold text-rose-700 dark:text-rose-300">Confirm Shopify publishing</p><p className="mt-1 text-xs text-dark-text2">Viktor will now change {batch.target_stores.map(store => store.toUpperCase()).join(" and ")} using only the approved listing plan. This does not run automatically and should be clicked only when you are ready.</p><div className="mt-3 flex flex-wrap justify-end gap-2"><button type="button" onClick={() => setPublishConfirm(false)} className="btn-secondary">Cancel</button><button type="button" disabled={disabled} onClick={() => { setPublishConfirm(false); void onStartStage(batch.id, "execute_listing", canRetry ? { retry_run_id: execution!.id } : { plan_hash: plan!.plan_hash! }); }} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-[11px] font-bold text-white hover:bg-rose-700 disabled:opacity-50"><Upload size={13} />Yes, publish approved products</button></div></div>}
        {canVerify && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3"><div><p className="text-xs font-semibold">Step 5: Verify the Shopify result</p><p className="mt-1 text-[10px] text-dark-text3">Viktor reads the affected products back and confirms the saved result.</p></div><button type="button" disabled={disabled} onClick={() => void onStartStage(batch.id, "verify_live")} className="btn-secondary shrink-0 disabled:opacity-50"><CheckCircle2 size={13} />Verify Shopify listing</button></div>}
        {canRetryVerification && <button type="button" disabled={disabled} onClick={() => void onStartStage(batch.id, "verify_live", { retry_run_id: verification!.id })} className="btn-secondary disabled:opacity-50"><RefreshCw size={13} />Retry verification</button>}
        {verification?.status === "completed" && <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300"><CheckCircle2 size={13} className="mr-1.5 inline" />Shopify listing verified. Open each product row to view its saved Shopify link.</div>}
      </div>
    </section> : <p className="py-5 text-xs text-dark-text3">Create a draft product before publishing to Shopify.</p>)}
  </section></div>;
  return <div className="space-y-4">
    <section className={`rounded-xl border p-5 ${resultStatus === "Needs your help" ? "border-amber-500/30 bg-amber-500/10" : resultStatus === "Check complete" ? "border-emerald-500/30 bg-emerald-500/10" : "border-indigo-500/25 bg-indigo-500/10"}`}>
      <div className={`text-sm font-bold ${statusTone(batch.status)}`}>{resultStatus}</div>
      <p className="mt-1 text-xs text-dark-text2">{resultMessage}</p>
      {retryStage && <button type="button" disabled={disabled} onClick={() => void onStartStage(batch.id, retryStage)} className="btn-primary mt-3 disabled:opacity-50"><RefreshCw size={13} />Try again</button>}
      {!retryStage && !runningRun && canDiscover && <button type="button" disabled={disabled} onClick={() => void onStartStage(batch.id, "inventory_discovery")} className="btn-primary mt-3 disabled:opacity-50"><RefreshCw size={13} />Continue checking</button>}
    </section>
    {runningRun && <ViktorProgress run={runningRun} runs={runs.some(run => run.id === runningRun.id) ? runs : [runningRun, ...runs]} />}
    <section className="rounded-xl border border-dark-border bg-dark-bg2 p-5">
      <dl className="grid grid-cols-3 gap-4 text-xs">
        <Detail label={retryStage && !hasInventoryDiscovery ? "Source" : "Result for"} value={batch.vendor || "Vendor not recorded"} /><Detail label="Store checked" value={batch.target_stores.length ? batch.target_stores.join(", ") : "Not selected"} /><Detail label="Source added" value={dateLabel(batch.received_at)} />
      </dl>
      {error && <div role="alert" className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {!runningRun && !retryStage && !hasInventoryDiscovery && <div className="grid gap-3 border-t border-dark-border pt-5 sm:grid-cols-3"><InventoryCount label="Products found" value={batch.style_count} /><InventoryCount label="Ready" value={batch.ready_count} /><InventoryCount label="Need your help" value={batch.missing_count} /></div>}
    </section>
    {hasInventoryDiscovery && <section className="rounded-xl border border-dark-border bg-dark-bg2 px-5"><InventoryDiscovery batch={batch} filter={candidateFilter} selected={selectedCandidates} disabled={disabled} onFilter={setCandidateFilter} onSelect={setSelectedCandidates} onDownload={onDownloadInventoryDiscovery} onPromote={onPromoteInventoryCandidates} /></section>}
  </div>;
}

function InventoryDiscovery({ batch, filter, selected, disabled, onFilter, onSelect, onDownload, onPromote }: {
  batch: ListingBatch;
  filter: string;
  selected: string[];
  disabled: boolean;
  onFilter: (value: string) => void;
  onSelect: (ids: string[]) => void;
  onDownload: (batchId: string) => Promise<void>;
  onPromote: (batchId: string, candidateIds: string[]) => Promise<void>;
}) {
  const candidates = batch.inventory_candidates || [];
  const filtered = candidates.filter(item => filter === "all" || (filter === "needs_attention" ? ["ambiguous_match", "needs_attention", "lookup_failed"].includes(item.match_status) : item.match_status === filter));
  const visible = filtered.slice(0, 500);
  const summary = batch.inventory_summary;
  const opportunities = new Set(candidates.filter(item => item.match_status === "listing_opportunity" && !item.promoted_style_id).map(item => item.id));
  const selectedStoreNames = batch.target_stores.map(store => store.toUpperCase()).join(" and ");
  const resultLabel = (candidate: ListingInventoryCandidate) => {
    if (candidate.match_status === "listing_opportunity") return `Missing ${selectedStoreNames}`;
    if (candidate.match_status === "already_listed") return "Already in Shopify";
    if (["ambiguous_match", "needs_attention"].includes(candidate.match_status)) return "Needs review";
    if (candidate.match_status === "lookup_failed") return "Check failed — retry needed";
    if (candidate.match_status === "pending") return "Waiting to be checked";
    return candidate.match_status.replaceAll("_", " ");
  };
  const toggle = (candidate: ListingInventoryCandidate, checked: boolean) => onSelect(checked ? [...selected, candidate.id] : selected.filter(id => id !== candidate.id));
  return <section className="border-b border-dark-border py-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-bold">Shopify check results</h3><div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1 shadow-sm dark:border-dark-border dark:bg-dark-bg3/70"><button type="button" disabled={disabled || selected.length === 0} onClick={() => void onPromote(batch.id, selected)} className="inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-3 text-[11px] font-bold text-white shadow-sm transition-colors hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:opacity-40"><FilePlus2 size={12} />Promote selected to listing preparation</button><button type="button" disabled={disabled} onClick={() => void onDownload(batch.id)} className="inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[11px] font-bold text-slate-600 transition-colors hover:bg-white hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:opacity-40 dark:text-dark-text2 dark:hover:bg-dark-bg2 dark:hover:text-dark-text"><Download size={12} />Download CSV</button></div></div>
    <div className="mt-2 grid grid-cols-2 gap-2 text-[10px] sm:grid-cols-5">
      <InventoryCount label="Total" value={summary?.total ?? batch.inventory_count ?? candidates.length} />
      <InventoryCount label="Already in Shopify" value={summary?.already_listed ?? candidates.filter(item => item.match_status === "already_listed").length} />
      <InventoryCount label="Missing from stores" value={summary?.listing_opportunity ?? batch.inventory_opportunities ?? opportunities.size} />
      <InventoryCount label="Needs review" value={summary?.ambiguous_match ?? batch.inventory_attention ?? candidates.filter(item => ["ambiguous_match", "needs_attention"].includes(item.match_status)).length} />
      <InventoryCount label="Check failed" value={summary?.lookup_failed ?? candidates.filter(item => item.match_status === "lookup_failed").length} />
    </div>
    <div className="mt-3 flex flex-wrap gap-1.5 rounded-xl bg-slate-50 p-1.5 dark:bg-dark-bg3/50" aria-label="Inventory result filters">{[
      ["all", "All"], ["listing_opportunity", "Missing from stores"], ["already_listed", "Already in Shopify"], ["needs_attention", "Needs review"], ["lookup_failed", "Check failed"],
    ].map(([value, label]) => <button key={value} type="button" onClick={() => onFilter(value)} className={`rounded-lg px-3 py-1.5 text-[10px] font-semibold transition-colors ${filter === value ? "bg-white text-indigo-600 shadow-sm dark:bg-dark-bg2 dark:text-indigo-300" : "text-dark-text3 hover:bg-white/70 hover:text-dark-text dark:hover:bg-dark-bg2/70"}`}>{label}</button>)}</div>
    <div className="mt-3 max-h-80 overflow-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
      <ColorableTable id="ListingCustomTemplatePage-3"><table className="w-full min-w-[760px] text-left text-xs"><thead className="sticky top-0 z-10 bg-dark-bg2 text-[10px] uppercase tracking-wide text-slate-500 dark:text-dark-text3"><tr><th className="w-16 px-2 py-2.5">Choose</th><th className="px-2 py-2.5">SKU from your sheet</th><th className="px-2 py-2.5">Quantity</th><th className="px-2 py-2.5">Shopify result</th><th className="px-2 py-2.5">Matching product</th><th className="px-2 py-2.5">Last checked</th></tr></thead><tbody>{visible.map(candidate => {
        const match = candidate.matches?.[0];
        const link = match && [match.product_url, match.url, match.live_url, match.admin_url].find(value => typeof value === "string") as string | undefined;
        const result = resultLabel(candidate);
        const resultStyle = candidate.match_status === "already_listed" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : candidate.match_status === "listing_opportunity" ? "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300" : candidate.match_status === "pending" ? "bg-slate-500/10 text-slate-600 dark:text-dark-text2" : "bg-amber-500/10 text-amber-700 dark:text-amber-300";
        return <tr key={candidate.id} className="border-t border-dark-border/50 align-middle transition-colors hover:bg-dark-bg3/50 h-10"><td className="px-2 py-2"><input type="checkbox" aria-label={`Choose ${candidate.sku}`} disabled={!opportunities.has(candidate.id)} checked={selected.includes(candidate.id)} onChange={event => toggle(candidate, event.target.checked)} className="accent-indigo-500 disabled:opacity-30" /></td><td className="px-2 py-2 font-semibold text-dark-text">{candidate.sku}</td><td className="px-2 py-2 font-medium text-dark-text2">{candidate.available ?? "-"}</td><td className="px-2 py-2"><span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-semibold ${resultStyle}`}>{result}</span></td><td className="px-2 py-2">{link ? <a href={link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-semibold text-indigo-600 hover:underline dark:text-indigo-300">{match?.title || match?.product_id || "Shopify product"}<ExternalLink size={11} /></a> : match ? <span className="text-dark-text2">{match.title || match.product_id || match.variant_id || "Match returned"}</span> : <span className="text-dark-text3">No match</span>}</td><td className="whitespace-nowrap px-2 py-2 text-[10px] text-dark-text3">{["pending", "lookup_failed"].includes(candidate.match_status) ? "Not checked" : dateLabel(candidate.verified_at)}</td></tr>;
      })}</tbody></table></ColorableTable>
      {!visible.length && <div className="grid min-h-28 place-items-center p-4 text-center"><div><PackageSearch size={20} className="mx-auto mb-2 text-slate-400" /><p className="text-xs font-semibold text-dark-text2">No results in this view</p><p className="mt-1 text-[10px] text-dark-text3">Choose another filter to see Shopify results.</p></div></div>}
    </div>
    {(filtered.length > visible.length || batch.inventory_candidates_truncated) && <p className="mt-2 text-[10px] text-dark-text3">Showing the first {visible.length.toLocaleString()} results. Download the CSV for the complete discovery.</p>}
    {summary?.verified_at && <p className="mt-2 text-[10px] text-dark-text3">Live Shopify verification: {dateLabel(summary.verified_at)}</p>}
  </section>;
}

function InventoryCount({ label, value }: { label: string; value: number }) {
  return <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-dark-border dark:bg-dark-bg3"><div className="text-sm font-bold text-dark-text">{value.toLocaleString()}</div><div className="mt-0.5 text-dark-text3">{label}</div></div>;
}

function ActionButton({ disabled, label, onClick }: { disabled: boolean; label: string; onClick: () => Promise<void> }) {
  return <div className="border-b border-dark-border py-4"><button type="button" disabled={disabled} onClick={() => void onClick()} className="btn-primary w-full justify-center disabled:cursor-not-allowed disabled:opacity-50">{disabled && <RefreshCw size={13} className="animate-spin" />}{label}</button></div>;
}

function StyleCard({ batch, style, disabled, onSave }: { batch: ListingBatch; style: ListingStyle; disabled: boolean; onSave: BatchDetailProps["onUpdateStyle"] }) {
  const variant = style.variants[0];
  const skuDetails = jovaniSkuDetails(style.vendor || style.brand, variant?.sku);
  const missingFields = style.missing_fields;
  const [expanded, setExpanded] = useState(false);
  const stored = (): ListingStyleUpdate => ({
    version: style.version, brand: style.brand, style_number: style.style_number,
    title: style.title, materials: style.materials, description: style.description, measurements: style.measurements,
    unit_cost: style.unit_cost, vendor_retail: style.vendor_retail, approved_price: style.approved_price,
    currency: style.currency, target_store: style.target_store, variant_id: variant?.id,
    color: variant?.color, size: variant?.size, image_urls: style.images.map(image => image.url),
  });
  const initial = (): ListingStyleUpdate => {
    const values = stored();
    return {
      ...values,
      style_number: values.style_number || skuDetails.styleNumber || null,
      color: values.color || skuDetails.color || null,
      size: values.size || skuDetails.size || null,
    };
  };
  const [form, setForm] = useState<ListingStyleUpdate>(initial);
  const set = (key: keyof ListingStyleUpdate, value: string) => setForm(current => ({ ...current, [key]: value.trim() ? value : null }));
  useEffect(() => setForm(initial()), [style.version]);
  const changed = changedListingStyleFields(form, stored());
  const dirty = Object.keys(changed).length > 1;
  const productParts = [style.brand, style.style_number, style.title].filter((value): value is string => Boolean(value));
  const productLabel = productParts.filter((value, index) => productParts.findIndex(item => item.trim().toLocaleLowerCase() === value.trim().toLocaleLowerCase()) === index).join(" | ") || "Draft product";
  const vendorLabel = style.vendor && !productLabel.split("|").some(part => part.trim().toLocaleLowerCase() === style.vendor.trim().toLocaleLowerCase()) ? style.vendor : "";
  const result = missingFields.length > 0 || ["needs_checking", "needs_attention", "requires_information", "ambiguous_match"].includes(style.status) ? "Needs your help" : friendlyStatus(style.status);
  return <>
    <tr className="border-t border-dark-border/50 align-middle transition-colors hover:bg-dark-bg3/50 h-10">
      <td className="px-2 py-2"><div className="max-w-xs font-semibold text-dark-text">{productLabel}</div>{vendorLabel && <div className="mt-1 text-[10px] text-dark-text3">{vendorLabel}</div>}</td>
      <td className="px-2 py-2 font-medium text-dark-text2">{style.variants.map(item => item.sku).filter(Boolean).slice(0, 2).join(", ") || "Not added"}{style.variants.filter(item => item.sku).length > 2 ? ` +${style.variants.filter(item => item.sku).length - 2}` : ""}</td>
      <td className="px-2 py-2"><span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-semibold ${result === "Needs your help" ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}`}>{result}</span></td>
      <td className="px-2 py-2"><div className="font-semibold text-dark-text">{missingFields.length ? `${missingFields.length} needed` : "Complete"}</div>{missingFields.length > 0 && <div className="mt-1 max-w-xs truncate text-[10px] capitalize text-dark-text3">{missingFields.slice(0, 3).map(field => field.replaceAll("_", " ")).join(", ")}{missingFields.length > 3 ? "…" : ""}</div>}</td>
      <td className="px-2 py-2 text-right"><button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[11px] font-bold text-slate-700 shadow-sm transition-colors hover:border-indigo-300 hover:text-indigo-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2">Edit details{expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}</button></td>
    </tr>
    {expanded && <tr className="border-t border-dark-border bg-dark-bg2"><td colSpan={5} className="p-4"><div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2">
      {missingFields.length > 0 && <p role="status" className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">Please add: <span className="capitalize">{missingFields.map(field => field.replaceAll("_", " ")).join(", ")}</span></p>}
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="text-[10px] text-dark-text3"><span className="mb-1 block">Vendor</span><div className="flex h-9 items-center rounded border border-dark-border bg-dark-bg2 px-3 text-xs text-dark-text2">{style.vendor || "Not recorded"}</div></div>
        {([["brand", "Brand"], ["style_number", "Style number"], ["title", "Selling title"], ["materials", "Materials"], ["measurements", "Measurements"]] as Array<[keyof ListingStyleUpdate, string]>).map(([key, label]) => <Field key={key} label={label} value={String(form[key] ?? "")} onChange={value => set(key, value)} />)}
        <Field label="Unit cost" value={form.unit_cost || ""} onChange={value => set("unit_cost", value)} inputMode="decimal" />
        <Field label="Vendor retail" value={form.vendor_retail || ""} onChange={value => set("vendor_retail", value)} inputMode="decimal" />
        <Field label="Approved selling price" value={form.approved_price || ""} onChange={value => set("approved_price", value)} inputMode="decimal" />
        <Field label="Currency" value={form.currency || ""} onChange={value => set("currency", value.toUpperCase())} maxLength={3} />
        {variant && <Field label={`Color${variant.sku ? ` (${variant.sku})` : ""}`} value={form.color || ""} onChange={value => set("color", value)} />}
        {variant && <Field label={`Size${variant.sku ? ` (${variant.sku})` : ""}`} value={form.size || ""} onChange={value => set("size", value)} />}
        <label className="text-[10px] text-dark-text3"><span className="mb-1 block">Target store</span><select value={form.target_store || ""} onChange={event => set("target_store", event.target.value)} className="input-field h-9 w-full"><option value="" disabled>Select a store</option>{batch.target_stores.map(store => <option key={store} value={store}>{store}</option>)}</select></label>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-[10px] text-dark-text3"><span className="mb-1 block">Description</span><textarea value={form.description || ""} onChange={event => set("description", event.target.value)} maxLength={10000} rows={3} className="input-field w-full resize-y" /></label>
        <label className="block text-[10px] text-dark-text3"><span className="mb-1 block">Image links (one per line)</span><textarea value={(form.image_urls || []).join("\n")} onChange={event => setForm(current => ({ ...current, image_urls: event.target.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) }))} maxLength={20000} rows={3} placeholder="https://..." className="input-field w-full resize-y" /></label>
      </div>
      <div className="grid gap-4 sm:grid-cols-[max-content_minmax(0,1fr)] sm:items-start">
        <button type="button" disabled={disabled || !dirty} onClick={() => void onSave(batch.id, style.id, changed)} className="btn-secondary disabled:opacity-50"><Save size={13} />Save product details</button>
        <div className="rounded-lg border border-dark-border bg-dark-bg3/40 p-3"><h4 className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">Variants ({style.variants.length})</h4>{style.variants.length ? <div className="mt-2 overflow-x-auto"><ColorableTable id="ListingCustomTemplatePage-4"><table className="w-full text-left text-xs"><thead className="text-[10px] text-dark-text3"><tr><th className="pb-1 pr-3">SKU</th><th className="pb-1 pr-3">Color</th><th className="pb-1">Size</th></tr></thead><tbody>{style.variants.map(variant => <tr key={variant.id} className="border-t border-dark-border/50 h-10"><td className="py-1 pr-3">{variant.sku || "-"}</td><td className="py-1 pr-3">{variant.color || "-"}</td><td className="py-1">{variant.size || "-"}</td></tr>)}</tbody></table></ColorableTable></div> : <p className="mt-1 text-xs text-dark-text3">No variants returned.</p>}</div>
      </div>
      {style.images.length > 0 && <div><h4 className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">Images</h4><div className="mt-2 flex flex-wrap gap-2">{style.images.map(image => <a key={image.id} href={image.url} target="_blank" rel="noreferrer" className="group relative"><img src={image.thumbnail_url || image.url} alt={`${style.style_number || "Product"}${image.color ? ` in ${image.color}` : ""}`} loading="lazy" className="h-16 w-16 rounded border border-dark-border object-cover" /><ExternalLink size={11} className="absolute right-1 top-1 rounded bg-black/60 p-0.5 text-white opacity-0 group-hover:opacity-100" /></a>)}</div></div>}
      {style.proposed_actions.length > 0 && <div><h4 className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">Exact proposed actions</h4><ul className="mt-2 space-y-1">{style.proposed_actions.map((action, index) => <li key={`${style.id}-action-${index}`} className="rounded bg-dark-bg2 px-2 py-1.5 text-xs"><span className="font-semibold">{action.action || "Change"}{action.store ? ` | ${action.store}` : ""}</span><pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words text-[10px] text-dark-text3">{JSON.stringify(action, null, 2)}</pre></li>)}</ul></div>}
      {style.shopify_product_id && <p className="break-all text-[10px] text-dark-text3">Shopify product ID: {style.shopify_product_id}</p>}
      {Boolean(style.verification_evidence?.length) && <details><summary className="cursor-pointer text-[10px] font-bold uppercase tracking-wide text-dark-text3">Verification evidence</summary><pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded bg-dark-bg2 p-2 text-[10px] text-dark-text3">{JSON.stringify(style.verification_evidence, null, 2)}</pre></details>}
      {style.live_url && <a href={style.live_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-300">Open verified Shopify product <ExternalLink size={12} /></a>}
    </div></td></tr>}
  </>;
}

function Field({ label, value, onChange, inputMode, maxLength = 500 }: { label: string; value: string; onChange: (value: string) => void; inputMode?: "decimal"; maxLength?: number }) {
  return <label className="text-[10px] text-dark-text3"><span className="mb-1 block">{label}</span><input value={value} onChange={event => onChange(event.target.value)} inputMode={inputMode} maxLength={maxLength} className="input-field h-9 w-full" /></label>;
}


function Detail({ label, value }: { label: string; value: string }) { return <div><dt className="text-[10px] text-dark-text3">{label}</dt><dd className="mt-1 break-words font-medium">{value}</dd></div>; }
function DetailList({ title, empty, items }: { title: string; empty: string; items: Array<{ key: string; title: string; detail: string; action?: { label: string; onClick: () => Promise<void> } }> }) {
  return <section className={title ? "border-b border-dark-border py-4 last:border-b-0 last:pb-0" : ""}>{title && <h3 className="text-xs font-bold">{title}</h3>}{items.length ? <ul className="mt-2 space-y-2">{items.map(item => <li key={item.key} className="flex items-center justify-between gap-2 rounded-lg bg-dark-bg3 p-2 text-xs"><div className="min-w-0"><div className="truncate font-semibold">{item.title}</div><div className="mt-1 break-words text-[10px] text-dark-text3">{item.detail}</div></div>{item.action && <button type="button" onClick={() => void item.action!.onClick()} className="btn-secondary shrink-0 px-2 py-1 text-[10px]"><Download size={11} />{item.action.label}</button>}</li>)}</ul> : <p className="mt-2 text-xs text-dark-text3">{empty}</p>}</section>;
}
