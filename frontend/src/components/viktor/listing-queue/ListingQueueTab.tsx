import { PopupHeader } from "../../ui/PopupHeader";
import { PageOverlay } from "../../ui/PageOverlay";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Copy,
  Cpu,
  ExternalLink,
  Gauge,
  Inbox,
  ListChecks,
  Loader2,
  MessageSquare,
  Package,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Store,
  Tag,
  X,
} from "lucide-react";

import { ViewSwitch } from "../../task_management/ui";
import ListingQueueHealth from "./ListingQueueHealth";
import { listingQueueApi } from "./api";
import UsageModal from "./UsageModal";
import type {
  ViktorListingQueueActionType,
  ViktorListingQueueActivity,
  ViktorListingQueueProduct,
  ViktorListingQueueSummary,
  ViktorListingQueueSyncStatus,
} from "./types";

type QueueFilter = "all" | "inventory" | "listings" | "review" | "completed";
type CompletionPeriod = "all" | "day" | "week" | "month" | "year";
type ActionType = ViktorListingQueueActionType;
type Selection =
  | { type: "product"; product: ViktorListingQueueProduct }
  | { type: "activity"; activity: ViktorListingQueueActivity };

const PAGE_SIZES = [25, 50, 100];
const COMPLETION_PERIODS: Array<{ key: CompletionPeriod; label: string; summaryKey: keyof ViktorListingQueueSummary }> = [
  { key: "all", label: "All time", summaryKey: "completed" },
  { key: "day", label: "Today", summaryKey: "completed_today" },
  { key: "week", label: "This week", summaryKey: "completed_week" },
  { key: "month", label: "This month", summaryKey: "completed_month" },
  { key: "year", label: "This year", summaryKey: "completed_year" },
];
const STORES = [
  { id: "tdo", label: "TDO" },
  { id: "wdo", label: "WDO" },
  { id: "im", label: "Immediate Apparel" },
  { id: "kos", label: "KOS" },
  { id: "faire", label: "Faire" },
];
const ACTIONS: Array<{ id: ActionType; label: string; section: Exclude<QueueFilter, "all" | "completed">; helper: string; placeholder: string }> = [
  { id: "publish_listing", label: "Publish new listing", section: "listings", helper: "Create a missing standard, Petite, or W listing.", placeholder: "Describe the listing, size profile, pricing, verified images, and desired Active or Draft status." },
  { id: "update_listing", label: "Update existing listing", section: "listings", helper: "Add or correct sizes, colors, content, media, pricing, status, or duplicates.", placeholder: "Describe exactly what Viktor should change and every field that must remain unchanged." },
  { id: "update_inventory", label: "Update inventory", section: "inventory", helper: "Change quantities or tracking without changing product content.", placeholder: "Provide the exact colors, sizes, quantities, and stores. State what inventory must remain unchanged." },
  { id: "review_question", label: "Review & ask a question", section: "review", helper: "Inspect the selected stores without making changes.", placeholder: "Describe what Viktor should investigate, compare, or verify. This action is read-only." },
];

const FILTERS = [
  { key: "all" as const, label: "All work", icon: ListChecks },
  { key: "inventory" as const, label: "Inventory", icon: Package },
  { key: "listings" as const, label: "Listings", icon: Tag },
  { key: "review" as const, label: "Needs review", icon: AlertTriangle },
  { key: "completed" as const, label: "Completed", icon: CheckCircle2 },
];
const EMPTY_SUMMARY: ViktorListingQueueSummary = {
  products: 0,
  inventory: 0,
  listings: 0,
  review: 0,
  completed: 0,
  completed_today: 0,
  completed_week: 0,
  completed_month: 0,
  completed_year: 0,
};
const normalizeSummary = (value: Partial<ViktorListingQueueSummary>): ViktorListingQueueSummary => ({ ...EMPTY_SUMMARY, ...value });

const STATUS_LABELS: Record<ViktorListingQueueActivity["status"], string> = {
  queued: "Queued",
  running: "Running",
  needs_review: "Needs review",
  partial: "Partial",
  completed: "Completed",
  failed: "Failed",
  timed_out: "Timed out",
  cancelled: "Cancelled",
};
const STATUS_STYLES: Record<ViktorListingQueueActivity["status"], string> = {
  queued: "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300",
  running: "bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300",
  needs_review: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
  partial: "bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
  completed: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
  failed: "bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300",
  timed_out: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
  cancelled: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
};

const activityStatusLabel = (activity: ViktorListingQueueActivity) =>
  activity.status === "completed" && activity.action_type === "review_question"
    ? "Reviewed"
    : STATUS_LABELS[activity.status];

const completionResultLabel = (activity: ViktorListingQueueActivity) => {
  if (activity.action_type === "review_question") return "Review completed";
  return "Viktor work completed (Shopify not verified)";
};

const productFromSelection = (selection: Selection): ViktorListingQueueProduct => {
  if (selection.type === "product") return selection.product;
  return selection.activity.queue_item;
};

const displayStyle = (product: ViktorListingQueueProduct) => product.style || "Style not provided";
const displayVendor = (product: ViktorListingQueueProduct) => product.vendor || "Vendor not provided";
const formatSheetValue = (value: string | number | null | undefined) => value == null || value === "" ? "Not provided" : String(value);
const isOutOfStock = (value: string | number | null | undefined): boolean => {
  if (value == null) return false;
  const str = String(value).trim().toLowerCase();
  return (
    str.includes("out of stock") ||
    str.includes("no stock") ||
    str.includes("sold out") ||
    str.includes("cancelled") ||
    str.includes("unavailable") ||
    str === "0"
  );
};
const areQuantitiesSame = (
  source: string | number | null | undefined,
  current: string | number | null | undefined,
) => {
  const normSource = String(source ?? "").trim().toLowerCase();
  const normCurrent = String(current ?? "").trim().toLowerCase();
  if (!normSource && !normCurrent) return true;
  if (!normSource || !normCurrent) return true;
  return normSource === normCurrent;
};
const renderQuantityBadge = (
  value: string | number | null | undefined,
  options?: { prefix?: string; className?: string },
) => {
  const formatted = formatSheetValue(value);
  if (formatted === "Not provided") return <span className="text-slate-400">Not provided</span>;
  const content = options?.prefix ? `${options.prefix}: ${formatted}` : formatted;
  if (isOutOfStock(value)) {
    return (
      <span className={`inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900 shadow-xs dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300 ${options?.className || ""}`}>
        <AlertTriangle className="h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>{content}</span>
      </span>
    );
  }
  return (
    <span className={`font-semibold text-slate-800 dark:text-slate-200 ${options?.className || ""}`}>
      {content}
    </span>
  );
};
const SHEET_DETAIL_FIELDS: Array<{ key: keyof ViktorListingQueueProduct; label: string; wide?: boolean }> = [
  { key: "batch_id", label: "Batch ID" },
  { key: "queue_id", label: "Queue ID" },
  { key: "source_file", label: "Source File" },
  { key: "source_row", label: "Source Row" },
  { key: "vendor", label: "Vendor" },
  { key: "sku", label: "SKU" },
  { key: "style", label: "Style" },
  { key: "color", label: "Color" },
  { key: "size", label: "Size" },
  { key: "source_quantity", label: "Source Quantity", wide: true },
  { key: "current_quantity", label: "Current Quantity" },
];

const formatDate = (value: string | null | undefined) => {
  if (!value) return "—";
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
};

const buildBrief = (
  product: ViktorListingQueueProduct,
  actionType: ActionType,
  stores: string[],
  instructions: string,
  approvalFirst: boolean,
) => {
  const action = ACTIONS.find(item => item.id === actionType);
  const storeLabels = STORES.filter(store => stores.includes(store.id)).map(store => store.label);
  return [
    "Viktor product work request",
    `Style: ${formatSheetValue(product.style)}`,
    `SKU: ${formatSheetValue(product.sku)}`,
    `Queue ID: ${product.queue_id}`,
    `Vendor: ${formatSheetValue(product.vendor)}`,
    `Requested action: ${action?.label || actionType}`,
    `Storefront scope: ${storeLabels.join(", ")}`,
    `Current quantity: ${formatSheetValue(product.current_quantity)}`,
    `Validation status: ${formatSheetValue(product.validation_status)}`,
    `TDO match status: ${formatSheetValue(product.tdo_match_status)}`,
    `Approval first: ${approvalFirst ? "Yes — return a plan before making changes" : "No — execute directly when the request is clear"}`,
    `User request: ${instructions.trim()}`,
    "Use the connected store tools, follow the TDO listing policy, and verify every change by reading the affected listing back.",
  ].filter(Boolean).join("\n");
};

const HIGHLIGHT_REGEX = /(\b[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+\b|\bActive\b|\bDraft\b|\b(?:0\s+available\s+inventory|0\s+inventory|out\s+of\s+stock|inventory\s+to\s+0)\b|\b(?:tracked|untracked|not\s+tracked)\b)/gi;

function renderHighlightedViktorText(text?: string | null) {
  if (!text) return null;
  const parts = text.split(HIGHLIGHT_REGEX);
  return (
    <span className="whitespace-pre-wrap">
      {parts.map((part, index) => {
        const lower = part.toLowerCase();
        if (lower === "active") {
          return (
            <span key={index} className="font-semibold text-emerald-600 dark:text-emerald-400">
              Active
            </span>
          );
        }
        if (lower === "draft") {
          return (
            <span key={index} className="font-semibold text-slate-500 dark:text-slate-400">
              Draft
            </span>
          );
        }
        if (
          lower === "0 available inventory" ||
          lower === "0 inventory" ||
          lower === "out of stock" ||
          lower === "inventory to 0"
        ) {
          return (
            <span key={index} className="font-semibold text-amber-600 dark:text-amber-400">
              {part}
            </span>
          );
        }
        if (lower === "tracked") {
          return (
            <span key={index} className="font-semibold text-slate-900 dark:text-slate-100">
              {part}
            </span>
          );
        }
        if (lower === "untracked" || lower === "not tracked") {
          return (
            <span key={index} className="font-medium text-slate-400 dark:text-slate-500">
              {part}
            </span>
          );
        }
        if (/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+$/.test(part)) {
          return (
            <span key={index} className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
              {part}
            </span>
          );
        }
        return part;
      })}
    </span>
  );
}

const newRequestId = () => globalThis.crypto?.randomUUID?.()
  || `listing-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function ListingQueueTab() {
  const [activeFilter, setActiveFilter] = useState<QueueFilter>("all");
  const [completionPeriod, setCompletionPeriod] = useState<CompletionPeriod>("all");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [sort, setSort] = useState<"newest" | "style" | "vendor" | "inventory">("newest");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [products, setProducts] = useState<ViktorListingQueueProduct[]>([]);
  const [activities, setActivities] = useState<ViktorListingQueueActivity[]>([]);
  const [summary, setSummary] = useState<ViktorListingQueueSummary>(EMPTY_SUMMARY);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [actionType, setActionType] = useState<ActionType | "">("");
  const [stores, setStores] = useState<string[]>(["tdo"]);
  const [instructions, setInstructions] = useState("");
  const [approvalFirst, setApprovalFirst] = useState(false);
  const [continuation, setContinuation] = useState("");
  const [polling, setPolling] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionResult, setActionResult] = useState("");
  const [resultCopied, setResultCopied] = useState(false);

  const copyResultText = async (text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setResultCopied(true);
      setTimeout(() => setResultCopied(false), 2000);
    } catch {
      // ignore
    }
  };
  const [usageOpen, setUsageOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<ViktorListingQueueSyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState("");
  // Audit view (the Audit Template's health layout) is the default; the classic queue stays one click away.
  const [view, setView] = useState<"health" | "classic">("health");
  const [healthActivities, setHealthActivities] = useState<ViktorListingQueueActivity[]>([]);
  const [healthProducts, setHealthProducts] = useState<ViktorListingQueueProduct[]>([]);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthFetchedAt, setHealthFetchedAt] = useState<Date | null>(null);

  const refresh = useCallback(() => setRefreshKey(key => key + 1), []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setPage(1);
  }, [activeFilter, completionPeriod, debouncedQuery, sort, pageSize]);

  useEffect(() => {
    if (view !== "health") return;
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: "no-store" as const };
    setHealthLoading(true);
    setError("");
    Promise.all([
      listingQueueApi.products({ page: 1, per_page: 50, search: "", sort: "newest" }, options),
      ...(["inventory", "listings", "review", "completed"] as const).map(name =>
        listingQueueApi.activities({ view: name, page: 1, per_page: 100, search: "", period: "all" }, options)),
    ]).then(([productPage, ...activityPages]) => {
      const byId = new Map<number, ViktorListingQueueActivity>();
      for (const activityPage of activityPages) for (const item of activityPage.items as ViktorListingQueueActivity[]) byId.set(item.id, item);
      setHealthProducts(productPage.items as ViktorListingQueueProduct[]);
      setHealthActivities(Array.from(byId.values()).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))));
      setHealthFetchedAt(new Date());
    }).catch(failure => {
      if (failure?.name !== "AbortError") setError(failure?.message || "Could not load the Listing Queue.");
    }).finally(() => {
      if (!controller.signal.aborted) setHealthLoading(false);
    });
    return () => controller.abort();
  }, [view, refreshKey]);

  useEffect(() => {
    if (view !== "classic") return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const request = activeFilter === "all"
      ? listingQueueApi.products(
        { page, per_page: pageSize, search: debouncedQuery, sort },
        { signal: controller.signal, cache: "no-store" },
      )
      : listingQueueApi.activities(
        {
          view: activeFilter,
          page,
          per_page: pageSize,
          search: debouncedQuery,
          period: activeFilter === "completed" ? completionPeriod : undefined,
        },
        { signal: controller.signal, cache: "no-store" },
      );

    request.then(response => {
      if (activeFilter === "all") {
        setProducts(response.items as ViktorListingQueueProduct[]);
        setActivities([]);
      } else {
        setActivities(response.items as ViktorListingQueueActivity[]);
        setProducts([]);
      }
      setTotal(response.total);
      setTotalPages(response.total_pages);
    }).catch(failure => {
      if (failure?.name !== "AbortError") setError(failure?.message || "Could not load the Listing Queue.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [view, activeFilter, completionPeriod, debouncedQuery, page, pageSize, refreshKey, sort]);

  useEffect(() => {
    const controller = new AbortController();
    listingQueueApi.summary({ signal: controller.signal, cache: "no-store" })
      .then(value => setSummary(normalizeSummary(value)))
      .catch(failure => {
        if (failure?.name !== "AbortError") setError(failure?.message || "Could not load queue totals.");
      });
    return () => controller.abort();
  }, [refreshKey]);

  useEffect(() => {
    const controller = new AbortController();
    const loadStatus = () => listingQueueApi.syncStatus({ signal: controller.signal, cache: "no-store" })
      .then(setSyncStatus)
      .catch(failure => {
        if (failure?.name !== "AbortError") setSyncFeedback(failure?.message || "Could not load sync status.");
      });
    void loadStatus();
    const timer = window.setInterval(loadStatus, 60_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [refreshKey]);

  useEffect(() => {
    if (!selected) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) setSelected(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [selected, submitting]);

  useEffect(() => {
    if (selected?.type !== "activity" || !["queued", "running"].includes(selected.activity.status)) return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      setPolling(true);
      try {
        const response = await listingQueueApi.getActivity(selected.activity.id, { cache: "no-store" });
        if (stopped) return;
        setSelected({ type: "activity", activity: response.activity });
        setActionResult(response.activity.result_summary || "");
        setActionError(response.activity.error_message || response.activity.reconciliation_error || "");
        if (!["queued", "running"].includes(response.activity.status)) refresh();
      } catch (failure: any) {
        if (!stopped) setActionError(failure?.message || "Could not refresh the Viktor run.");
      } finally {
        if (!stopped) {
          setPolling(false);
          timer = window.setTimeout(poll, 4000);
        }
      }
    };
    void poll();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [refresh, selected?.type === "activity" ? selected.activity.id : null, selected?.type === "activity" ? selected.activity.status : null]);

  const openProduct = (product: ViktorListingQueueProduct) => {
    setSelected({ type: "product", product });
    setActionType("");
    setStores(["tdo"]);
    setInstructions("");
    setApprovalFirst(false);
    setContinuation("");
    setCopyState("idle");
    setActionError("");
    setActionResult("");
  };

  const openActivity = (activity: ViktorListingQueueActivity) => {
    setSelected({ type: "activity", activity });
    setActionType(activity.action_type);
    setStores(activity.storefronts.length ? activity.storefronts : ["tdo"]);
    setInstructions(activity.instructions || "");
    setApprovalFirst(activity.action_type === "review_question" ? false : Boolean(activity.approval_first));
    setContinuation("");
    setCopyState("idle");
    setActionError(activity.error_message || "");
    setActionResult(activity.result_summary || "");
    void listingQueueApi.getActivity(activity.id, { cache: "no-store" })
      .then(response => {
        setSelected(current => current?.type === "activity" && current.activity.id === activity.id
          ? { type: "activity", activity: response.activity }
          : current);
        setActionError(response.activity.error_message || "");
        setActionResult(response.activity.result_summary || "");
      })
      .catch(failure => setActionError(failure?.message || "Could not load Viktor call details."));
  };

  const copyBrief = async () => {
    if (!selected || !actionType) return;
    try {
      await navigator.clipboard.writeText(buildBrief(productFromSelection(selected), actionType, stores, instructions, approvalFirst));
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  const viktorRunning = selected?.type === "activity" && ["queued", "running"].includes(selected.activity.status);

  const sendToViktor = async () => {
    if (!selected || !actionType || stores.length === 0 || !instructions.trim() || submitting || viktorRunning) return;
    const product = productFromSelection(selected);
    setSubmitting(true);
    setActionError("");
    setActionResult("");
    let activity: ViktorListingQueueActivity | null = null;
    try {
      const created = await listingQueueApi.createActivity({
        request_id: newRequestId(),
        catalog_row_id: product.id,
        action_type: actionType,
        storefronts: stores,
        instructions: instructions.trim(),
        approval_first: actionType === "review_question" ? false : approvalFirst,
      });
      activity = created.activity;
      setSelected({ type: "activity", activity });
      setActionResult(activity.result_summary || "");
      refresh();
    } catch (failure: any) {
      const message = failure?.message || "Viktor could not process this product.";
      setActionError(message);
      if (activity) refresh();
    } finally {
      setSubmitting(false);
    }
  };

  const continueWithViktor = async (approved = false) => {
    if (!selected || selected.type !== "activity" || submitting) return;
    const message = approved
      ? "Approved. Execute the proposed plan exactly as described, within the original product and storefront scope."
      : continuation.trim();
    if (!message) return;
    setSubmitting(true);
    setActionError("");
    try {
      const response = await listingQueueApi.continueActivity(selected.activity.id, message);
      setSelected({ type: "activity", activity: response.activity });
      setContinuation("");
      setActionResult("");
      refresh();
    } catch (failure: any) {
      setActionError(failure?.message || "Could not continue this Viktor request.");
    } finally {
      setSubmitting(false);
    }
  };

  const syncNow = async () => {
    if (syncing || syncStatus?.running) return;
    setSyncing(true);
    setSyncFeedback("");
    try {
      const response = await listingQueueApi.syncNow();
      setSyncStatus(response.status);
      setSyncFeedback(`Synced ${response.result.total_rows.toLocaleString()} rows: ${response.result.inserted} new, ${response.result.updated} updated.`);
      refresh();
    } catch (failure: any) {
      setSyncFeedback(failure?.message || "Listing Queue sync failed.");
    } finally {
      setSyncing(false);
    }
  };

  const toggleAutoSync = async () => {
    if (!syncStatus || syncing) return;
    setSyncing(true);
    setSyncFeedback("");
    try {
      const next = await listingQueueApi.setAutoSync(!syncStatus.auto_enabled);
      setSyncStatus(next);
      setSyncFeedback(next.auto_enabled ? "Nightly auto sync enabled." : "Nightly auto sync paused.");
    } catch (failure: any) {
      setSyncFeedback(failure?.message || "Could not update auto sync.");
    } finally {
      setSyncing(false);
    }
  };

  const [completingActivityId, setCompletingActivityId] = useState<number | null>(null);
  const [activityToComplete, setActivityToComplete] = useState<ViktorListingQueueActivity | null>(null);
  const [completionError, setCompletionError] = useState("");

  const requestCompleteActivity = (activity: ViktorListingQueueActivity) => {
    setCompletionError("");
    setActivityToComplete(activity);
  };

  const confirmCompleteActivity = async () => {
    if (!activityToComplete) return;
    setCompletingActivityId(activityToComplete.id);
    setCompletionError("");
    try {
      await listingQueueApi.completeActivity(activityToComplete.id);
      setActivities(current => current.filter(item => item.id !== activityToComplete.id));
      setTotal(current => Math.max(0, current - 1));
      if (selected?.type === "activity" && selected.activity.id === activityToComplete.id) {
        setSelected(null);
      }
      listingQueueApi.summary({ cache: "no-store" }).then(value => setSummary(normalizeSummary(value))).catch(() => { });
      setActivityToComplete(null);
    } catch (failure: any) {
      setCompletionError(failure?.message || "Failed to move work log to Completed");
    } finally {
      setCompletingActivityId(null);
    }
  };

  useEffect(() => {
    if (!activityToComplete) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !completingActivityId) {
        setActivityToComplete(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activityToComplete, completingActivityId]);

  const counts: Record<QueueFilter, number> = {
    all: summary.products,
    inventory: summary.inventory,
    listings: summary.listings,
    review: summary.review,
    completed: summary.completed,
  };
  const activeItems = activeFilter === "all" ? products.length : activities.length;
  const firstItem = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastItem = Math.min(page * pageSize, total);
  const pageNumbers = useMemo(() => {
    const start = Math.max(1, Math.min(page - 2, totalPages - 4));
    return Array.from({ length: Math.min(5, totalPages) }, (_, index) => start + index);
  }, [page, totalPages]);
  const selectedProduct = selected ? productFromSelection(selected) : null;
  const selectedActivity = selected?.type === "activity" ? selected.activity : null;
  const selectedProductUrl = selectedProduct?.tdo_product_variant_id.startsWith("http://") || selectedProduct?.tdo_product_variant_id.startsWith("https://")
    ? selectedProduct.tdo_product_variant_id
    : "";
  const selectedActionDefinition = actionType ? ACTIONS.find(action => action.id === actionType) : null;
  const viewSwitch = null;
  const healthActions = <>
    {viewSwitch}
    <button type="button" className="tm-btn" title="Usage" aria-label="Usage" onClick={() => setUsageOpen(true)}><Gauge size={15} /></button>
    <button type="button" className="tm-btn tm-cta" onClick={syncNow} disabled={!syncStatus?.configured || syncing || syncStatus?.running} aria-busy={syncing || syncStatus?.running}>
      {syncing || syncStatus?.running ? "Syncing…" : "Sync sheet"}
    </button>
  </>;

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-100/60 text-slate-900 dark:bg-dark-bg dark:text-dark-text">
      {view === "health" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error && <div role="alert" className="m-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300">{error}</div>}
          {syncFeedback && <p role="status" className="px-4 pt-2 text-[10px] text-slate-500 dark:text-slate-400">{syncFeedback}</p>}
          <ListingQueueHealth activities={healthActivities} products={healthProducts} summary={summary}
            onOpenActivity={openActivity} onOpenProduct={openProduct} fetchedAt={healthFetchedAt}
            refreshing={healthLoading} onRefresh={refresh} headerActions={healthActions} />
        </div>
      ) : (<>
      <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3 dark:border-dark-border dark:bg-dark-bg2 sm:px-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white dark:bg-indigo-500"><ListChecks className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1"><h2 className="text-sm font-semibold text-slate-950 dark:text-white">Listing Queue</h2><p className="truncate text-[11px] text-slate-500 dark:text-slate-400">Google Sheet queue cached in app.db and connected to Viktor product work.</p>{syncStatus?.last_completed_at && <p className="mt-0.5 text-[9px] text-slate-400">Last synced {formatDate(syncStatus.last_completed_at)} by {syncStatus.last_trigger || "sync"}</p>}</div>
          <div className="ml-auto">{viewSwitch}</div>
          <div className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5 shadow-sm dark:border-dark-border dark:bg-dark-bg3">
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(syncStatus?.auto_enabled)}
              aria-label="Automatic nightly sync"
              title="Run the listing queue sync automatically each night"
              onClick={toggleAutoSync}
              disabled={!syncStatus?.configured || syncing}
              className="inline-flex h-7 items-center gap-1.5 rounded px-2 font-sans text-[10px] font-medium text-slate-700 transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <span>Auto</span>
              <span className={`relative h-3.5 w-6 shrink-0 rounded-full transition-colors ${syncStatus?.auto_enabled ? "bg-indigo-600" : "bg-slate-300 dark:bg-slate-600"}`}>
                <span className={`absolute left-0.5 top-0.5 h-2.5 w-2.5 rounded-full bg-white shadow-sm transition-transform ${syncStatus?.auto_enabled ? "translate-x-2.5" : "translate-x-0"}`} />
              </span>
            </button>
            <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-slate-200 dark:bg-dark-border" />
            <button
              type="button"
              onClick={syncNow}
              disabled={!syncStatus?.configured || syncing || syncStatus?.running}
              className="inline-flex h-7 items-center gap-1.5 rounded bg-indigo-600 px-2.5 font-sans text-[10px] font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
             aria-busy={syncing || syncStatus?.running}>
              <RefreshCw className={`h-3 w-3 `} />
              {syncing || syncStatus?.running ? "Syncing…" : "Sync sheet"}
            </button>
            <button
              type="button"
              aria-label="Refresh queue"
              title="Refresh queue"
              onClick={refresh}
              disabled={loading}
              className="ml-0.5 inline-flex h-7 w-7 items-center justify-center rounded font-sans text-slate-500 transition-colors hover:bg-white hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
             aria-busy={loading}>
              <RefreshCw className={`h-3.5 w-3.5 `} />
            {loading && <span className="sr-only">Working…</span>}</button>
          </div>
        </div>
        {syncFeedback && <p role="status" className={`mt-2 text-[10px] ${syncStatus?.status === "error" ? "text-rose-600 dark:text-rose-300" : "text-slate-500 dark:text-slate-400"}`}>{syncFeedback}</p>}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden lg:grid lg:grid-cols-[200px_minmax(0,1fr)]">
        <aside className="shrink-0 border-b border-slate-200 bg-slate-50/80 p-3 dark:border-dark-border dark:bg-dark-bg2 lg:flex lg:flex-col lg:border-b-0 lg:border-r lg:p-4">
          <div className="mb-2 hidden px-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400 dark:text-slate-500 lg:block">Views</div>
          <nav aria-label="Listing queue views" className="flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible">
            {FILTERS.map(({ key, label, icon: Icon }) => (
              <button key={key} type="button" onClick={() => setActiveFilter(key)} aria-pressed={activeFilter === key} className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-[11px] font-medium transition-colors lg:w-full ${activeFilter === key ? "bg-white text-slate-950 shadow-sm ring-1 ring-inset ring-slate-200 dark:bg-dark-bg3 dark:text-white dark:ring-dark-border" : "text-slate-600 hover:bg-white hover:text-slate-950 dark:text-slate-400 dark:hover:bg-dark-bg3 dark:hover:text-white"}`}>
                <Icon className={`h-4 w-4 ${activeFilter === key ? "text-indigo-600 dark:text-indigo-300" : ""}`} /><span>{label}</span><span className="ml-auto rounded-md bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">{counts[key].toLocaleString()}</span>
              </button>
            ))}
          </nav>
          <button type="button" onClick={() => setUsageOpen(true)} className="mt-2 inline-flex w-full items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] font-semibold text-slate-700 shadow-sm transition-colors hover:border-indigo-300 hover:text-indigo-700 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-200 dark:hover:border-indigo-700 dark:hover:text-indigo-300 lg:mt-auto">
            <Gauge className="h-4 w-4 text-indigo-600 dark:text-indigo-300" /><span>Usage</span><span className="ml-auto rounded-md bg-indigo-50 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">Calls</span>
          </button>
        </aside>

        <main className="min-h-0 overflow-y-auto p-3 sm:p-4">
          <div className="mx-auto max-w-7xl space-y-3">
            <section aria-label="Queue summary" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 dark:border-dark-border dark:bg-dark-border lg:grid-cols-4">
              {[
                { label: "Queue items", value: summary.products, detail: "Google Sheet → app.db", icon: Inbox, color: "text-indigo-600 dark:text-indigo-300" },
                { label: "Inventory work", value: summary.inventory, detail: "Inventory action logs", icon: Package, color: "text-amber-600 dark:text-amber-300" },
                { label: "Listing work", value: summary.listings, detail: "Listing action logs", icon: Tag, color: "text-violet-600 dark:text-violet-300" },
                { label: "Applied", value: summary.completed, detail: "Completed work", icon: CheckCircle2, color: "text-emerald-600 dark:text-emerald-300" },
              ].map(({ label, value, detail, icon: Icon, color }) => (
                <div key={label} className="flex min-h-20 items-start justify-between gap-2.5 bg-white p-3 dark:bg-dark-bg2"><div className="min-w-0"><p className="text-[10px] font-medium text-slate-600 dark:text-slate-300">{label}</p><div className={`mt-0.5 text-xl font-semibold tabular-nums ${color}`}>{value.toLocaleString()}</div><p className="mt-0.5 truncate text-[9px] text-slate-500 dark:text-slate-400">{detail}</p></div><span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-50 dark:bg-dark-bg3 ${color}`}><Icon className="h-3.5 w-3.5" /></span></div>
              ))}
            </section>

            {activeFilter === "completed" && (
              <section aria-label="Completed work periods" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {COMPLETION_PERIODS.map(({ key, label, summaryKey }) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={completionPeriod === key}
                    onClick={() => setCompletionPeriod(key)}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${completionPeriod === key ? "border-emerald-500 bg-emerald-50 text-emerald-800 ring-1 ring-emerald-500/20 dark:border-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-200" : "border-slate-200 bg-white text-slate-600 hover:border-emerald-300 dark:border-dark-border dark:bg-dark-bg2 dark:text-slate-300"}`}
                  >
                    <span className="block text-[9px] font-semibold uppercase tracking-wide">{label}</span>
                    <span className="mt-0.5 block text-lg font-semibold tabular-nums">{summary[summaryKey].toLocaleString()}</span>
                  </button>
                ))}
              </section>
            )}

            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-dark-border dark:bg-dark-bg2">
              <div className="flex flex-col gap-3 border-b border-slate-200 p-4 dark:border-dark-border lg:flex-row lg:items-center lg:justify-between">
                <div><h3 className="text-base font-semibold text-slate-950 dark:text-white">{FILTERS.find(item => item.key === activeFilter)?.label}</h3><p className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">Showing {firstItem.toLocaleString()}–{lastItem.toLocaleString()} of {total.toLocaleString()}</p></div>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <label className="relative min-w-0 sm:w-72"><span className="sr-only">Search Listing Queue</span><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder={activeFilter === "all" ? "Search style, SKU, vendor, or queue..." : "Search style, vendor, or action..."} className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-8 text-xs text-slate-800 outline-none transition focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/10 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text" />{query && <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"><X className="h-3.5 w-3.5" /></button>}</label>
                  {activeFilter === "all" && <select value={sort} onChange={event => setSort(event.target.value as typeof sort)} aria-label="Sort products" className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] font-medium text-slate-700 outline-none focus:border-indigo-500 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-200"><option value="newest">Newest products</option><option value="style">Style A–Z</option><option value="vendor">Vendor A–Z</option><option value="inventory">Highest inventory</option></select>}
                </div>
              </div>

              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2 text-[10px] font-medium text-slate-500 dark:border-dark-border/70 dark:text-slate-400"><span>{activeItems.toLocaleString()} rows on this page</span><span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />{activeFilter === "all" ? "Source · Google Sheet via app.db" : "Source · Viktor work log"}</span></div>
              {error && <div role="alert" className="m-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300">{error}</div>}
              {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Listing Queue" kind="table" labels={["Vendor","SKU","Quantity","Status"]} rows={4} />}>{loading ? null : (
                <div className="divide-y divide-slate-100 dark:divide-dark-border/70">
                  {activeFilter === "all" ? products.map(product => (
                    <button key={product.id} type="button" onClick={() => openProduct(product)} className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none dark:hover:bg-dark-bg3 sm:px-5">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-400 dark:bg-slate-800"><Package className="h-5 w-5" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5"><span className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">Sheet queue</span>{product.validation_status && <span className="text-[9px] font-medium text-slate-400">{product.validation_status}</span>}</span>
                        <span className="mt-1 block truncate text-xs font-semibold text-slate-900 dark:text-white">{displayStyle(product)}<span className="font-normal text-slate-500 dark:text-slate-400"> · {displayVendor(product)}</span></span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                          <span>SKU {formatSheetValue(product.sku)}</span>
                          <span>·</span>
                          <span>{[product.color, product.size].filter(Boolean).join(" / ") || "Variant not provided"}</span>
                          <span>·</span>
                          {renderQuantityBadge(product.source_quantity || product.current_quantity, { prefix: "Source Qty" })}
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-indigo-500 dark:text-slate-600" />
                    </button>
                  )) : activities.map(activity => {
                    const product = activity.queue_item;
                    return (
                      <div key={activity.id} className="group flex w-full items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-slate-50 focus-within:bg-slate-50 dark:hover:bg-dark-bg3 sm:px-5">
                        <button type="button" onClick={() => openActivity(activity)} className="flex min-w-0 flex-1 items-start gap-3 text-left focus:outline-none">
                          <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${activity.status === "failed" ? "bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-300" : activity.section === "inventory" ? "bg-amber-50 text-amber-600 dark:bg-amber-950/50 dark:text-amber-300" : activity.section === "listings" ? "bg-violet-50 text-violet-600 dark:bg-violet-950/50 dark:text-violet-300" : "bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300"}`}>{activity.section === "inventory" ? <Package className="h-4 w-4" /> : activity.section === "listings" ? <Tag className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}</span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-1.5"><span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">{activity.action_label}</span><span className={`rounded-md px-2 py-0.5 text-[9px] font-medium ${STATUS_STYLES[activity.status]}`}>{activityStatusLabel(activity)}</span></span>
                            <span className="mt-1 block truncate text-xs font-semibold text-slate-900 dark:text-white">{displayStyle(product)}<span className="font-normal text-slate-500 dark:text-slate-400"> · {displayVendor(product)}</span></span>
                            <span className="mt-1 block line-clamp-2 text-[11px] leading-4 text-slate-600 dark:text-slate-300">{activity.result_summary || activity.error_message || activity.instructions || "Waiting for Viktor's result."}</span>
                            <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[9px] font-medium text-slate-500 dark:text-slate-400">
                              <span>{product.queue_id}</span>
                              {renderQuantityBadge(product.source_quantity || product.current_quantity, { prefix: "Source Qty" })}
                              <span>{formatDate(activeFilter === "completed" && activity.completed_at ? activity.completed_at : activity.created_at)}</span>
                              <span className="font-mono">#{activity.id}</span>
                            </span>
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          {activeFilter !== "completed" && (
                            <button
                              type="button"
                              title="Close Viktor work log"
                              aria-label={`Move work log #${activity.id} to Completed`}
                              disabled={completingActivityId === activity.id}
                              onClick={(event) => {
                                event.stopPropagation();
                                requestCompleteActivity(activity);
                              }}
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-emerald-50 hover:text-emerald-600 disabled:opacity-40 dark:hover:bg-emerald-950/40 dark:hover:text-emerald-300 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
                            >
                              {completingActivityId === activity.id ? <Loader2 className="h-4 w-4 animate-spin text-emerald-500" /> : <CheckCircle2 className="h-4 w-4" />}
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label="View activity details"
                            onClick={() => openActivity(activity)}
                            className="flex h-8 w-8 items-center justify-center text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-indigo-500 dark:text-slate-600"
                          >
                            <ChevronRight className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {activeItems === 0 && !error && <div className="flex flex-col items-center justify-center px-5 py-14 text-center"><Search className="h-8 w-8 text-slate-300 dark:text-slate-600" /><div className="mt-3 text-sm font-semibold text-slate-700 dark:text-slate-200">No results found</div><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Try clearing the search or choose another view.</p></div>}
                </div>
              )}</PageLoadingBoundary>}

              <div className="flex flex-col gap-2 border-t border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-dark-border dark:bg-dark-bg3/40 sm:flex-row sm:items-center sm:justify-between"><div className="flex items-center gap-2 text-[10px] text-slate-500"><span>Rows per page</span><select value={pageSize} onChange={event => setPageSize(Number(event.target.value))} className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] dark:border-dark-border dark:bg-dark-bg2">{PAGE_SIZES.map(size => <option key={size} value={size}>{size}</option>)}</select></div><div className="flex items-center gap-1"><button type="button" aria-label="Previous page" disabled={page <= 1 || loading} onClick={() => setPage(current => Math.max(1, current - 1))} className="tdo-pager-btn"><ChevronLeft className="h-3.5 w-3.5" /></button>{pageNumbers.map(number => <button key={number} type="button" onClick={() => setPage(number)} aria-current={page === number ? "page" : undefined} className={`h-7 min-w-7 rounded-md border px-1.5 text-[10px] font-semibold ${page === number ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-200 bg-white text-slate-600 dark:border-dark-border dark:bg-dark-bg2 dark:text-slate-300"}`}>{number}</button>)}<button type="button" aria-label="Next page" disabled={page >= totalPages || loading} onClick={() => setPage(current => Math.min(totalPages, current + 1))} className="tdo-pager-btn"><ChevronRight className="h-3.5 w-3.5" /></button></div></div>
            </section>
          </div>
        </main>
      </div>
      </>)}

      {selected && selectedProduct && (
        <PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[70] flex justify-end bg-slate-950/45 backdrop-blur-[1px]" onMouseDown={event => { if (event.currentTarget === event.target && !submitting) setSelected(null); }}>
          <aside role="dialog" aria-modal="true" aria-label={`Product ${displayStyle(selectedProduct)}`} className="flex h-full w-full max-w-lg flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-dark-border dark:bg-dark-bg2">
            <PopupHeader crumbs="Listing queue" kind={<span className="tm-pillbtn">{selectedActivity ? selectedActivity.action_label : "Sheet queue item"}</span>} title={<h2 className="tm-ttl">{displayStyle(selectedProduct)}</h2>} subtitle={displayVendor(selectedProduct)} review={{ kind: "listing_product", label: "Listing product" }} status={selectedActivity && <span className={`rounded-md px-2 py-0.5 text-[9px] font-medium ${STATUS_STYLES[selectedActivity.status]}`}>{activityStatusLabel(selectedActivity)}</span>} actions={<>{selectedActivity && selectedActivity.status !== "completed" && <button type="button" title="Close Viktor work log" aria-label="Close Viktor work log" disabled={completingActivityId === selectedActivity.id} onClick={() => requestCompleteActivity(selectedActivity)} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-emerald-50 hover:text-emerald-600 disabled:opacity-40 dark:hover:bg-emerald-950/40 dark:hover:text-emerald-300">{completingActivityId === selectedActivity.id ? <Loader2 className="h-4 w-4 animate-spin text-emerald-500" /> : <CheckCircle2 className="h-4 w-4" />}</button>}<button autoFocus type="button" onClick={() => setSelected(null)} disabled={submitting} aria-label="Close product details" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:hover:bg-dark-bg3 dark:hover:text-white"><X className="h-4 w-4" /></button></>} />

            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto bg-slate-50/60 p-4 dark:bg-dark-bg">
              <section className="flex gap-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2">
                <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-400 dark:bg-slate-800"><Package className="h-6 w-6" /></span>
                <dl className="grid min-w-0 flex-1 grid-cols-2 gap-x-4 gap-y-2 text-xs">
                  <div><dt className="text-[9px] font-semibold uppercase text-slate-400">Vendor</dt><dd className="mt-0.5 font-medium text-slate-700 dark:text-slate-200">{formatSheetValue(selectedProduct.vendor)}</dd></div>
                  <div><dt className="text-[9px] font-semibold uppercase text-slate-400">SKU</dt><dd className="mt-0.5 break-words font-medium text-slate-700 dark:text-slate-200">{formatSheetValue(selectedProduct.sku)}</dd></div>
                  {areQuantitiesSame(selectedProduct.source_quantity, selectedProduct.current_quantity) ? (
                    <div><dt className="text-[9px] font-semibold uppercase text-slate-400">Quantity</dt><dd className="mt-1">{renderQuantityBadge(selectedProduct.source_quantity || selectedProduct.current_quantity, { className: "text-xs" })}</dd></div>
                  ) : (
                    <>
                      <div><dt className="text-[9px] font-semibold uppercase text-indigo-600 dark:text-indigo-400">Source quantity (Sheet)</dt><dd className="mt-1">{renderQuantityBadge(selectedProduct.source_quantity, { className: "text-xs" })}</dd></div>
                      <div><dt className="text-[9px] font-semibold uppercase text-slate-400">Current quantity</dt><dd className="mt-1">{renderQuantityBadge(selectedProduct.current_quantity, { className: "text-xs" })}</dd></div>
                    </>
                  )}
                  <div className="col-span-2"><dt className="text-[9px] font-semibold uppercase text-slate-400">Variant</dt><dd className="mt-0.5 break-words font-medium text-slate-700 dark:text-slate-200">{[selectedProduct.color, selectedProduct.size].filter(Boolean).join(" / ") || "Not provided"}</dd></div>
                </dl>
              </section>
              {selectedProductUrl && <a href={selectedProductUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-700 dark:border-dark-border dark:bg-dark-bg2 dark:text-slate-200"><span>Open TDO product</span><ExternalLink className="h-3.5 w-3.5" /></a>}
              <details className="group overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-dark-border dark:bg-dark-bg2">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 dark:hover:bg-dark-bg3 [&::-webkit-details-marker]:hidden">
                  <span><span className="block text-xs font-semibold text-slate-900 dark:text-white">Sheet details</span><span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">Source, quantities and evidence</span></span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-90" />
                </summary>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-slate-100 px-4 py-4 text-xs dark:border-dark-border">
                  {SHEET_DETAIL_FIELDS.map(field => <div key={field.key} className={field.wide ? "col-span-2" : undefined}><dt className="text-[9px] font-semibold uppercase text-slate-400">{field.label}</dt><dd className="mt-0.5 whitespace-pre-wrap break-words text-slate-700 dark:text-slate-200">{formatSheetValue(selectedProduct[field.key] as string | number | null)}</dd></div>)}
                </dl>
              </details>
              {selectedActivity && ["queued", "running"].includes(selectedActivity.status) && <section className="rounded-lg border border-blue-200 bg-blue-50/70 p-4 dark:border-blue-900/60 dark:bg-blue-950/20"><div className="flex items-center gap-2 text-xs font-semibold text-blue-800 dark:text-blue-200"><Clock className="h-4 w-4" />Viktor is working in the selected stores</div><p className="mt-1.5 text-[10px] leading-4 text-blue-700/80 dark:text-blue-300/80">The run uses Viktor's connected store tools. This drawer refreshes automatically.</p>{selectedActivity.viktor_run_id && <p className="mt-2 font-mono text-[9px] text-blue-600 dark:text-blue-300">Run {selectedActivity.viktor_run_id}</p>}</section>}
              {selectedActivity && (actionResult || selectedActivity.result_summary || selectedActivity.error_message) && (() => {
                const isFailed = selectedActivity.status === "failed";
                const resultText = actionResult || selectedActivity.result_summary || selectedActivity.error_message || "";
                const totalTokens = selectedActivity.attempts?.reduce((sum, att) => sum + (att.input_tokens + att.output_tokens), 0) || 0;
                return (
                  <section className={`rounded-lg border p-3.5 ${isFailed ? "border-rose-200 bg-rose-50/60 dark:border-rose-900/60 dark:bg-rose-950/20" : "border-slate-200 bg-white dark:border-dark-border dark:bg-dark-bg2"}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-500 dark:text-slate-400">Viktor result</span>
                        {isFailed ? (
                          <span className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[9px] font-semibold text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                            Failed
                          </span>
                        ) : selectedActivity.status === "completed" ? (
                          <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300">
                            {completionResultLabel(selectedActivity)}
                          </span>
                        ) : (
                          <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-medium text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-300">
                            Completed
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => copyResultText(resultText)}
                        className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-400 transition-colors hover:text-slate-700 dark:hover:text-slate-200"
                        title="Copy result"
                      >
                        {resultCopied ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                            <span className="font-semibold text-emerald-600 dark:text-emerald-400">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>

                    <p className="mt-2 text-xs leading-5 text-slate-700 dark:text-slate-200">
                      {renderHighlightedViktorText(resultText)}
                    </p>

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2 text-[9px] text-slate-500 dark:border-dark-border dark:text-slate-400">
                      {selectedActivity.duration_ms != null && <span>{(selectedActivity.duration_ms / 1000).toFixed(1)}s total</span>}
                      <span>·</span>
                      <span>{selectedActivity.attempts?.length || 0} Viktor call{(selectedActivity.attempts?.length || 0) === 1 ? "" : "s"}</span>
                      {totalTokens > 0 && (
                        <>
                          <span>·</span>
                          <span>{totalTokens.toLocaleString()} tokens</span>
                        </>
                      )}
                    </div>
                  </section>
                );
              })()}

              {selectedActivity && Boolean(selectedActivity.attempts?.length) && <section className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><div className="flex items-center justify-between"><div><div className="text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-500 dark:text-slate-400">Viktor calls</div><p className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">Total latency and tokens for each call.</p></div><span className="rounded-md bg-slate-100 px-2 py-1 text-[9px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">{selectedActivity.attempts!.length} total</span></div><div className="mt-3 divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 dark:divide-dark-border dark:border-dark-border">{selectedActivity.attempts!.map(attempt => <div key={attempt.id} className="flex items-center justify-between gap-3 px-3 py-2.5"><div className="min-w-0"><div className="truncate text-[10px] font-semibold text-slate-800 dark:text-slate-100">Call {attempt.attempt_number} · {attempt.operation === "initial" ? "Initial request" : "Continuation"}</div><div className="mt-1 text-[9px] text-slate-500 dark:text-slate-400">{attempt.latency_ms != null ? `${(attempt.latency_ms / 1000).toFixed(1)}s total` : "In progress"} · {attempt.usage_reported ? `${(attempt.input_tokens + attempt.output_tokens).toLocaleString()} tokens (${attempt.input_tokens.toLocaleString()} in · ${attempt.output_tokens.toLocaleString()} out)` : "Tokens not recorded"}</div>{attempt.error_message && <p className="mt-1 truncate text-[9px] text-rose-600 dark:text-rose-300">{attempt.error_message}</p>}</div><span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-medium capitalize text-slate-600 dark:bg-slate-800 dark:text-slate-300">{attempt.status.replaceAll("_", " ")}</span></div>)}</div></section>}

              {selectedActivity && ["needs_review", "partial", "failed", "timed_out"].includes(selectedActivity.status) && (
                <section className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-dark-border dark:bg-dark-bg2">
                  <div className="flex items-center justify-between">
                    <div className="text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-500 dark:text-slate-400">
                      Continue the same Viktor request
                    </div>
                    <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-medium text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                      Awaiting input
                    </span>
                  </div>

                  {selectedActivity.requires_action_prompt && (
                    <div className="mt-2 rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 text-xs text-slate-800 dark:border-dark-border dark:bg-dark-bg3/60 dark:text-slate-200">
                      {renderHighlightedViktorText(selectedActivity.requires_action_prompt)}
                    </div>
                  )}

                  <textarea
                    value={continuation}
                    onChange={event => setContinuation(event.target.value)}
                    rows={3}
                    placeholder="Answer Viktor or add the missing detail..."
                    className="mt-2.5 w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-100"
                  />

                  <div className="mt-2.5 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => continueWithViktor(false)}
                      disabled={!continuation.trim() || submitting}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-200"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Send reply</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => continueWithViktor(true)}
                      disabled={submitting}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Approve and continue</span>
                    </button>
                  </div>
                </section>
              )}

              <section className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2">
                <div className="flex items-center gap-2"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white dark:bg-indigo-500"><ClipboardCheck className="h-4 w-4" /></span><div><div className="text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-500 dark:text-slate-400">Viktor action brief</div><h4 className="text-sm font-semibold text-slate-900 dark:text-white">Customize the work</h4></div></div>
                <label className="mt-4 block text-[10px] font-bold text-slate-600 dark:text-slate-300">What should Viktor do?<select value={actionType} onChange={event => { const nextAction = event.target.value as ActionType; setActionType(nextAction); if (nextAction === "review_question") setApprovalFirst(false); }} className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-medium text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-100"><option value="" disabled>Select an action</option>{ACTIONS.map(action => <option key={action.id} value={action.id}>{action.label}</option>)}</select></label>
                {selectedActionDefinition && <div className="mt-2 space-y-1 text-[10px] text-slate-500 dark:text-slate-400"><p>{selectedActionDefinition.helper}</p><p>This work will be logged in <strong className="text-slate-700 dark:text-slate-200">{FILTERS.find(item => item.key === selectedActionDefinition.section)?.label}</strong>.</p></div>}
                <fieldset className="mt-4"><legend className="text-[10px] font-bold text-slate-600 dark:text-slate-300">Storefront scope <span className="text-rose-500">Required</span></legend><div className="mt-2 flex flex-wrap gap-2">{STORES.map(store => { const checked = stores.includes(store.id); return <button key={store.id} type="button" onClick={() => setStores(current => checked ? current.filter(value => value !== store.id) : [...current, store.id])} aria-pressed={checked} className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-medium transition-colors ${checked ? "border-slate-900 bg-slate-900 text-white dark:border-indigo-500 dark:bg-indigo-500" : "border-slate-200 bg-white text-slate-600 hover:border-slate-400 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-300"}`}><Store className="mr-1 inline h-3 w-3" />{store.label}</button>; })}</div></fieldset>
                <label className="mt-4 block text-[10px] font-bold text-slate-600 dark:text-slate-300">Request to Viktor <span className="text-rose-500">Required</span><textarea value={instructions} onChange={event => setInstructions(event.target.value)} rows={6} placeholder={selectedActionDefinition?.placeholder || "Describe the exact work Viktor should perform."} className="mt-1.5 w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs leading-5 text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-100" /></label>
                {actionType !== "review_question" && <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-dark-border dark:bg-dark-bg3"><input type="checkbox" checked={approvalFirst} onChange={event => setApprovalFirst(event.target.checked)} className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" /><span><span className="block text-[10px] font-semibold text-slate-700 dark:text-slate-200">Approval first</span><span className="mt-0.5 block text-[9px] leading-4 text-slate-500 dark:text-slate-400">Viktor returns the exact plan and waits before changing a store.</span></span></label>}
                {actionError && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[10px] leading-4 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">{actionError}</p>}
                <div className="mt-4 grid grid-cols-2 gap-2"><button type="button" onClick={copyBrief} disabled={!actionType || !instructions.trim()} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-200"><Copy className="h-3.5 w-3.5" />{copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy brief"}</button><button type="button" onClick={sendToViktor} disabled={!actionType || stores.length === 0 || !instructions.trim() || submitting || viktorRunning} title={viktorRunning ? "Wait for the current Viktor run to finish" : undefined} className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50" aria-busy={submitting || viktorRunning}>{<Send className="h-3.5 w-3.5" />}{submitting ? "Starting…" : viktorRunning ? "Viktor is working…" : "Send to Viktor"}</button></div>
                {viktorRunning && <p aria-live="polite" className="mt-2 text-center text-[10px] font-medium text-blue-700 dark:text-blue-300">The current run must finish before another request can start.</p>}
              </section>
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><div className="flex items-center justify-between gap-3 text-[10px] text-slate-500 dark:text-slate-400"><span>{selectedActivity ? <><span className="font-mono">Activity #{selectedActivity.id}</span> · {selectedActivity.status === "completed" && selectedActivity.completed_at ? "completed" : "requested"} {formatDate(selectedActivity.status === "completed" && selectedActivity.completed_at ? selectedActivity.completed_at : selectedActivity.created_at)}</> : <><span className="font-mono">{selectedProduct.queue_id || `Queue #${selectedProduct.id}`}</span> · Google Sheet</>}</span>{polling && <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" />Refreshing</span>}</div>{selectedActivity && ["queued", "running"].includes(selectedActivity.status) && <div className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-50 px-3 py-2.5 text-xs font-semibold text-blue-700 dark:bg-blue-950/40 dark:text-blue-300"><Loader2 className="h-3.5 w-3.5 animate-spin" />Viktor is working</div>}{selectedActivity?.status === "completed" && <div className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-50 px-3 py-2.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5" />{completionResultLabel(selectedActivity)}</div>}</div>
          </aside>
        </div></PageOverlay>
      )}
      <UsageModal open={usageOpen} onClose={() => setUsageOpen(false)} />

      {activityToComplete && createPortal(
        <div
          className="tdo-dialog-scrim fixed inset-0 z-[10000] flex items-center justify-center p-4 backdrop-blur-xs"
          onMouseDown={event => {
            if (event.target === event.currentTarget && !completingActivityId) {
              setActivityToComplete(null);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="complete-confirm-title"
            className="tdo-dialog-panel w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-dark-border dark:bg-dark-bg2"
          >
            <div className="flex items-start gap-3.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
                <CheckCircle2 className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <h3 id="complete-confirm-title" className="text-sm font-semibold text-slate-950 dark:text-white">
                  Close Viktor work log
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  Close Viktor work log <span className="font-semibold text-slate-800 dark:text-slate-200">#{activityToComplete.id}</span> ({activityToComplete.action_label})? This does not verify the result in Shopify.
                </p>
                {completionError && (
                  <p role="alert" className="mt-2.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
                    {completionError}
                  </p>
                )}
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2.5 border-t border-slate-100 pt-3 dark:border-dark-border/70">
              <button
                type="button"
                disabled={Boolean(completingActivityId)}
                onClick={() => setActivityToComplete(null)}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-200 dark:hover:bg-dark-border"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(completingActivityId)}
                onClick={confirmCompleteActivity}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
              >
                {completingActivityId === activityToComplete.id ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Moving…
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Close work log
                  </>
                )}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
