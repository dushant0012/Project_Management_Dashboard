import type { Product } from "../../types";
import {
  PUSH_RETRY_HINT,
  PUSH_CONTEXT_PATTERN,
  PUSH_FAILURE_PATTERN,
  withPushFailureRetryHint,
  METRIC_WINDOWS,
  TAG_PREFIX_FILTERS,
  PRODUCT_EDIT_TABS,
  DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY,
  PRODUCT_EDIT_TAB_VISIBILITY_KEY,
  PRODUCT_EDIT_TAB_DELETED_KEY,
  PRODUCT_OVERVIEW_SECTIONS,
  DEFAULT_PRODUCT_OVERVIEW_SECTIONS,
  PRODUCT_OVERVIEW_SECTIONS_PREF_KEY,
  PRODUCT_OVERVIEW_SECTIONS_DELETED_KEY,
  GOOGLE_LABEL_KEY_OPTIONS,
  STORES,
  PUSH_STORES,
  STORE_LABELS,
  BULK_STATUS_OPTIONS,
  FALLBACK_BULK_BEST_TAGS,
  FALLBACK_BULK_TOP_TAGS,
  FALLBACK_BULK_PIN_TAGS,
  FALLBACK_BULK_NO_TAGS,
  BULK_CURATED_TAG_PREFIXES,
  shouldHideBulkTagOption,
  BULK_TAG_SHEET_ID,
  BULK_TAG_SHEET_GID,
  BULK_TAG_SHEET_URL,
  DEFAULT_BULK_CURATED_TAGS,
  parseCsvRows,
  cleanSheetTags,
  readSingleColumnRows,
  fetchSheetRangeTags,
  PAGE_SIZE,
  PRODUCT_COLUMNS_PREF_KEY,
  DEFAULT_VENDOR,
  NEW_YORK_VENDOR_FILTER,
  NEW_YORK_VENDOR_NAMES,
  HIDDEN_VENDOR_FILTERS,
  PRODUCT_COLUMNS,
  PRODUCT_COLUMN_SOURCE,
  PRODUCT_COLUMN_SYNC_GROUP,
  FELYA_ONLY_PRODUCT_COLUMN_KEYS,
  DEFAULT_PRODUCT_COLUMN_ORDER,
  STICKY_SEAM,
  STICKY_EDGE,
  EXTRA_GOOGLE_LABEL_COLUMNS,
  GOOGLE_LABEL_TABLE_FIELDS,
  HIDDEN_BY_DEFAULT_COLUMNS,
  DEFAULT_PRODUCT_COLUMNS,
  TAG_FILTER_COLUMN_KEYS,
  ANALYTICS_METRIC_COLUMN_KEYS,
  ANALYTICS_PRESET_COLUMN_KEYS,
  LISTING_PRESET_COLUMN_KEYS,
  EXPORT_COLUMNS,
  DEFAULT_EXPORT_COLUMNS,
  liveSoldClientCache,
  LIVE_SOLD_CLIENT_MS,
} from "./constants";
import type {
  ProdTab,
  ViewWindow,
  MetricWindow,
  TagPrefixFilter,
  InventoryFilter,
  ApprovalFilter,
  ChannelStatusFilter,
  SavedPriceItem,
  SavedTagItem,
  SavedCustomLabelItem,
  ProductSyncField,
  ProductSyncStoreResult,
  PricePushStats,
  ShopifyPushHistoryItem,
  ShopifyPushHistoryResponse,
  ProductReturnDetail,
  ProductReturnGroup,
  BulkPushMode,
  SheetNotePayload,
  SingleEditMode,
  ProductEditTabMode,
  ProductOverviewSectionsPreference,
  BulkAccessRule,
  BulkAccessUserPrefs,
  BulkTagPushTarget,
  BulkTagStoreSelection,
  GoogleLabelKey,
  BulkStatusGroup,
  PricePushTarget,
  SalesChannel,
  SalesChannelMap,
  ProductColumnKey,
  ColumnPresetView,
  ProductColumnsPreference,
  ExportColumnKey,
  PushStore,
  BulkCuratedTags,
  PriceInputWithModifiersProps,
  TagPrefixSelectorColumnProps,
} from "./types";

export function placeTdoStatusAfterStock(order: ProductColumnKey[]): ProductColumnKey[] {
  const anchoredKeys: ProductColumnKey[] = ["totalReviews", "avgRating", "tdoChannelStatus"];
  const withoutAnchored = order.filter(key => !anchoredKeys.includes(key));
  const stockIndex = withoutAnchored.indexOf("stock");
  if (stockIndex === -1) return [...withoutAnchored, ...anchoredKeys];
  return [
    ...withoutAnchored.slice(0, stockIndex + 1),
    ...anchoredKeys,
    ...withoutAnchored.slice(stockIndex + 1),
  ];
}

export function customLabelDraftId(styleNumber: string, key: GoogleLabelKey) {
  return `${styleNumber}::${key}`;
}

export function normalizeProductColumnOrder(order: ProductColumnKey[]): ProductColumnKey[] {
  const known = new Set(DEFAULT_PRODUCT_COLUMN_ORDER);
  const savedOrder = Array.isArray(order) ? order.filter((key): key is ProductColumnKey => known.has(key)) : [];
  const mergedOrder = [...savedOrder, ...DEFAULT_PRODUCT_COLUMN_ORDER.filter(key => !savedOrder.includes(key))];
  // Place the new column beside Stock for existing preferences; preserve later reordering.
  if (!savedOrder.includes("daysOfInventory")) {
    mergedOrder.splice(mergedOrder.indexOf("daysOfInventory"), 1);
    mergedOrder.splice(mergedOrder.indexOf("stock") + 1, 0, "daysOfInventory");
  }
  const withPricingColumnsAnchored = (() => {
    const withoutPricingColumns = mergedOrder.filter(key => !["retailMultiplier", "wholesaleMultiplier", "cost", "wholesaleDiff"].includes(key));
    const retailIdx = withoutPricingColumns.indexOf("retail");
    const withRetailMultiplier = retailIdx === -1
      ? [...withoutPricingColumns, "retailMultiplier" as ProductColumnKey]
      : [...withoutPricingColumns.slice(0, retailIdx + 1), "retailMultiplier" as ProductColumnKey, ...withoutPricingColumns.slice(retailIdx + 1)];
    const wholesaleIdx = withRetailMultiplier.indexOf("wholesale");
    if (wholesaleIdx === -1) return [...withRetailMultiplier, "wholesaleMultiplier" as ProductColumnKey, "cost" as ProductColumnKey, "wholesaleDiff" as ProductColumnKey];
    return [
      ...withRetailMultiplier.slice(0, wholesaleIdx + 1),
      "wholesaleMultiplier" as ProductColumnKey,
      "cost" as ProductColumnKey,
      "wholesaleDiff" as ProductColumnKey,
      ...withRetailMultiplier.slice(wholesaleIdx + 1),
    ];
  })();
  const withSalesColumnsAnchored = (() => {
    const anchoredSales: ProductColumnKey[] = ["retailSold", "returnNo"];
    const withoutAnchoredSales = withPricingColumnsAnchored.filter(key => !anchoredSales.includes(key));
    const soldIndex = withoutAnchoredSales.indexOf("sold");
    if (soldIndex === -1) return [...withoutAnchoredSales, ...anchoredSales];
    return [
      ...withoutAnchoredSales.slice(0, soldIndex + 1),
      ...anchoredSales,
      ...withoutAnchoredSales.slice(soldIndex + 1),
    ];
  })();
  const withoutSemrush = withSalesColumnsAnchored.filter(key => key !== "semrushVolume" && key !== "semrushPosition");
  const viewsIndex = withoutSemrush.indexOf("views");
  const insertAt = viewsIndex >= 0 ? viewsIndex : withoutSemrush.length;
  const withSemrush = [
    ...withoutSemrush.slice(0, insertAt),
    "semrushVolume" as ProductColumnKey,
    "semrushPosition" as ProductColumnKey,
    ...withoutSemrush.slice(insertAt),
  ];
  const withoutExtraLabels = withSemrush.filter(key => !EXTRA_GOOGLE_LABEL_COLUMNS.includes(key));
  const customLabelIndex = withoutExtraLabels.indexOf("customLabel");
  if (customLabelIndex === -1) return [...withoutExtraLabels, ...EXTRA_GOOGLE_LABEL_COLUMNS];
  return [
    ...withoutExtraLabels.slice(0, customLabelIndex + 1),
    ...EXTRA_GOOGLE_LABEL_COLUMNS,
    ...withoutExtraLabels.slice(customLabelIndex + 1),
  ];
}

export function windowDays(w: ViewWindow): number {
  return w === "30d" ? 30 : w === "60d" ? 60 : w === "90d" ? 90 : 365;
}

export function soldFieldForWindow(window: ViewWindow): "units_sold_30d" | "units_sold_60d" | "units_sold_90d" | "units_sold_12m" {
  if (window === "60d") return "units_sold_60d";
  if (window === "90d") return "units_sold_90d";
  if (window === "12m" || window === "1yr") return "units_sold_12m";
  return "units_sold_30d";
}

export function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function normalizeDailyPageviews(rows: any[], days: number): any[] {
  const byDate = new Map<string, any>();
  rows.forEach(row => {
    if (row?.date) byDate.set(String(row.date), row);
  });

  const today = new Date();
  const normalized: any[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - i);
    const key = formatLocalDate(date);
    normalized.push(byDate.get(key) || { date: key, pageviews: 0 });
  }
  return normalized;
}

export function normalizeDailySold(rows: any[], days: number): any[] {
  const byDate = new Map<string, any>();
  rows.forEach(row => {
    if (row?.date) byDate.set(String(row.date), row);
  });

  const today = new Date();
  const normalized: any[] = [];
  // Match Shopify/Viktor's completed-day window: exclude the still-open
  // current day and include exactly `days` full calendar days ending yesterday.
  for (let i = days; i >= 1; i -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - i);
    const key = formatLocalDate(date);
    normalized.push(byDate.get(key) || { date: key, sold: 0 });
  }
  return normalized;
}

export function normalizeDailyReturns(rows: any[], days: number, expectedTotal?: number | null): any[] {
  const byDate = new Map<string, any>();
  rows.forEach(row => {
    if (row?.date) byDate.set(String(row.date), row);
  });

  const today = new Date();
  const normalized: any[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - i);
    const key = formatLocalDate(date);
    normalized.push(byDate.get(key) || { date: key, returns: 0 });
  }
  if (expectedTotal !== null && expectedTotal !== undefined && normalized.length > 0) {
    const currentTotal = normalized.reduce((sum, row) => sum + Number(row?.returns || 0), 0);
    const diff = Number(expectedTotal) - currentTotal;
    if (Number.isFinite(diff) && diff !== 0) {
      const targetIndex = [...normalized].reverse().findIndex(row => Number(row?.returns || 0) > 0);
      const idx = targetIndex >= 0 ? normalized.length - 1 - targetIndex : normalized.length - 1;
      normalized[idx] = { ...normalized[idx], returns: Math.max(0, Number(normalized[idx]?.returns || 0) + diff) };
    }
  }
  return normalized;
}

export function formatCostMultiplier(price: unknown, cost: unknown): string {
  const priceValue = Number(price);
  const costValue = Number(cost);
  return Number.isFinite(priceValue) && priceValue > 0 && Number.isFinite(costValue) && costValue > 0
    ? `${(priceValue / costValue).toFixed(1)} x`
    : "-";
}

export function adminLinkForProduct(p: Product, vendorFilter: string): string | null {
  const vendor = String(vendorFilter === "all" ? p.vendor || "" : vendorFilter).toLowerCase();
  const store =
    vendor.includes("wholesale") ? "wdo" :
      vendor.includes("discount") || vendor.includes("kos") ? "kos" :
        vendor.includes("immediate") || vendor === "ia" || vendor.includes(" ia") ? "im" :
          vendor.includes("dress outlet") || vendor.includes("tdo") ? "tdo" :
            "";

  const preferred = store ? (p as any)[`${store}_admin_link`] : null;
  return preferred || p.admin_link || p.tdo_admin_link || p.wdo_admin_link || p.kos_admin_link || p.im_admin_link || null;
}

export function parseTagList(value: string | null | undefined): string[] {
  const seen = new Set<string>();
  return (value || "")
    .split(",")
    .map(tag => tag.trim())
    .filter(tag => {
      if (!tag) return false;
      const key = tag.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function tagKey(tag: string): string {
  return tag.trim().toLowerCase();
}

export function sameTags(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const bKeys = new Set(b.map(tagKey));
  return a.every(tag => bKeys.has(tagKey(tag)));
}

export function diffTags(originalTags: string[], currentTags: string[]): { added: string[]; removed: string[] } {
  const originalKeys = new Set(originalTags.map(tagKey));
  const currentKeys = new Set(currentTags.map(tagKey));
  return {
    added: currentTags.filter(tag => !originalKeys.has(tagKey(tag))),
    removed: originalTags.filter(tag => !currentKeys.has(tagKey(tag))),
  };
}

export function readableList(labels: string[]): string {
  if (labels.length <= 1) return labels[0] || "";
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
}

// -- Status column logic ----------------------------------

export function getStatusInfo(p: Product) {
  const missing: string[] = [];
  const draft: string[] = [];
  const warnings: string[] = [];

  for (const s of STORES) {
    const pid = (p as any)[`${s}_product_id`];
    const status = ((p as any)[`${s}_status`] || "").toLowerCase();
    if (!pid || status === "none" || status === "") {
      missing.push(STORE_LABELS[s]);
    } else if (status === "draft") {
      draft.push(STORE_LABELS[s]);
    }
  }

  const faireStatus = String((p as any).faire_status || "").trim();
  const faireStoreLink = String((p as any).faire_store_link || "").trim();
  const faireStatusLower = faireStatus.toLowerCase();
  const faireIsPublished = faireStatusLower.includes("publish") && !faireStatusLower.includes("unpublish");
  if (faireStoreLink || faireIsPublished) {
    // Faire listing is reachable/active, so do not flag stale sheet status.
  } else if (!faireStatus || faireStatusLower === "none") {
    missing.push("Faire");
  } else if (faireStatusLower.includes("unpublish")) {
    warnings.push("Faire Unpublished");
  } else if (!faireStatusLower.includes("publish")) {
    warnings.push(`Faire ${faireStatus}`);
  }

  const chips: string[] = [
    ...missing.map(m => `Missing ${m}`),
    ...draft.map(d => `Draft ${d}`),
    ...warnings,
  ];
  const explanations = [
    missing.length
      ? `${readableList(missing)} ${missing.length === 1 ? "does" : "do"} not have this product.`
      : "",
    draft.length
      ? `${readableList(draft)} ${draft.length === 1 ? "is" : "are"} still saved as a draft.`
      : "",
    ...warnings.map(warning => warning === "Faire Unpublished" ? "Faire is currently unpublished." : `${warning}.`),
  ].filter(Boolean);
  if (missing.length === 0 && draft.length === 0 && warnings.length === 0) {
    return {
      dot: "bg-white/80",
      cls: "border-emerald-600 bg-emerald-600 text-white",
      textCls: "text-emerald-400",
      label: "Synced",
      chips: [] as string[],
      title: "Store listings are synced",
      explanation: "This product is available in every connected store.",
      action: "No action is needed.",
    };
  }
  if (missing.length === 0) {
    const parts = [
      draft.length ? `Draft on ${draft.join(", ")}` : "",
      ...warnings,
    ].filter(Boolean);
    return {
      dot: "bg-white/80",
      cls: "border-amber-600 bg-amber-600 text-white",
      textCls: "text-amber-400",
      label: parts.join(", "),
      chips,
      title: "Some store listings need attention",
      explanation: explanations.join(" "),
      action: "Review these stores before treating the product as fully synced.",
    };
  }
  const parts = [
    `Missing on ${missing.join(", ")}`,
    draft.length ? `Draft on ${draft.join(", ")}` : "",
    ...warnings,
  ].filter(Boolean);
  return {
    dot: "bg-white/80",
    cls: "border-red-600 bg-red-600 text-white",
    textCls: "text-red-400",
    label: parts.join(", "),
    chips,
    title: "Product is missing from stores",
    explanation: explanations.join(" "),
    action: "Review the missing or draft listings before syncing this product.",
  };
}

export function getTdoChannelStatusInfo(p: Product) {
  const tdoStatus = String((p as any).tdo_status || "").trim().toLowerCase();
  const tdoProductId = String((p as any).tdo_product_id || "").trim();

  if (tdoStatus === "active") {
    return {
      dot: "bg-emerald-400",
      cls: "border-emerald-600 bg-emerald-600 text-white",
      label: "Active",
    };
  }

  if (tdoStatus === "draft") {
    return {
      dot: "bg-amber-400",
      cls: "border-amber-600 bg-amber-600 text-white",
      label: "Draft",
    };
  }

  if (!tdoProductId || !tdoStatus || tdoStatus === "none") {
    return {
      dot: "bg-red-400",
      cls: "border-red-500/30 bg-red-500/10 text-red-300",
      label: "Unavailable",
    };
  }

  return {
    dot: "bg-dark-text3",
    cls: "border-dark-border bg-dark-bg3 text-dark-text3",
    label: tdoStatus,
  };
}

export function getInventoryIssueInfo(p: Product) {
  const items = STORES.map((store) => ({
    store,
    label: STORE_LABELS[store],
    value: (p as any)[`${store}_inventory`] as number | null | undefined,
  }));
  const present = items.filter(item => typeof item.value === "number" && Number.isFinite(item.value));
  const missing = items.filter(item => typeof item.value !== "number" || !Number.isFinite(item.value));
  const storeValues = items.map(item => ({
    label: item.label,
    value: typeof item.value === "number" && Number.isFinite(item.value) ? item.value : null,
  }));
  const countGroups = new Map<number, string[]>();
  present.forEach(item => {
    const value = item.value as number;
    countGroups.set(value, [...(countGroups.get(value) || []), item.label]);
  });
  const countSummary = Array.from(countGroups.entries())
    .map(([value, labels]) => `${readableList(labels)} ${labels.length === 1 ? "shows" : "show"} ${value.toLocaleString()} unit${value === 1 ? "" : "s"}`)
    .join(". ");

  if (present.length === STORES.length) {
    const first = present[0]?.value ?? 0;
    const equal = present.every(item => item.value === first);
    if (equal) {
      return {
        label: "Synced",
        chips: [] as string[],
        title: "Inventory matches in every store",
        explanation: `All four stores show ${first.toLocaleString()} unit${first === 1 ? "" : "s"}.`,
        action: "No action is needed.",
        storeValues,
        cls: "border-emerald-600 bg-emerald-600 text-white",
      };
    }
    const tdoItem = items.find(item => item.store === "tdo");
    const baseline = typeof tdoItem?.value === "number" && Number.isFinite(tdoItem.value)
      ? tdoItem.value
      : first;
    const mismatchStores = items
      .filter(item => typeof item.value === "number" && Number.isFinite(item.value) && item.value !== baseline)
      .map(item => item.label);
    return {
      label: `${mismatchStores.length ? mismatchStores.join(", ") : "Inventory"} mismatch`,
      chips: mismatchStores.length ? mismatchStores.map(s => `${s} mismatch`) : ["Inventory mismatch"],
      title: "Inventory counts do not match",
      explanation: `${countSummary}.`,
      action: "Open inventory details to compare and correct the store counts.",
      storeValues,
      cls: "border-red-600 bg-red-600 text-white",
    };
  }

  if (present.length > 0) {
    return {
      // The header badge describes the issue, not the affected store. The
      // store name remains visible in the per-store inventory values below.
      label: "Missing Inventory",
      chips: ["Missing Inventory"],
      title: "Inventory information is missing",
      explanation: `${readableList(missing.map(item => item.label))} ${missing.length === 1 ? "has" : "have"} not reported an inventory count${countSummary ? `. ${countSummary}.` : "."}`,
      action: "Open inventory details to check the missing store connection.",
      storeValues,
      cls: "border-amber-600 bg-amber-600 text-white",
    };
  }

  return {
    label: "No inventory data",
    chips: [] as string[],
    title: "No inventory information is available",
    explanation: "None of the four stores has reported an inventory count.",
    action: "Open inventory details to check the store connections.",
    storeValues,
    cls: "border-dark-accent bg-dark-accent text-white",
  };
}

export function getGmcApprovalInfo(p: Product) {
  const approved = Number(p.gmc_shopping_approved_count || 0);
  const disapproved = Number(p.gmc_shopping_disapproved_count || 0);
  const pending = Number(p.gmc_shopping_pending_count || 0);
  const unknown = Number(p.gmc_shopping_unknown_count || 0);
  const localDisapproved = Number(p.gmc_local_disapproved_count || 0);
  const status = (p.gmc_approval_status || "unknown").toLowerCase();
  const hasGmcRows = Number(p.gmc_status_rows || 0) > 0;
  const title = [
    "Dashboard approval combines Shopping approval with blocking GMC errors across the displayed channels.",
    hasGmcRows ? "" : "No matching product was found in the latest GMC raw status report.",
    `GMC errors: ${Number(p.gmc_error_count || 0)}; warnings: ${Number(p.gmc_warning_count || 0)} (warnings alone do not block approval).`,
    status === "partial" ? "Approved Shopping offers exist, but some GMC errors or disapprovals need attention." : "",
    `Shopping online: ${approved} approved, ${disapproved} disapproved, ${pending} pending, ${unknown} unknown`,
    localDisapproved ? `Local disapproved rows: ${localDisapproved}` : "",
  ].filter(Boolean).join("\n");

  if (status === "approved") {
    return { label: "Approved", cls: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300", title };
  }
  if (status === "partial") {
    return { label: "Partial", cls: "border-amber-600 bg-amber-600 text-white", title };
  }
  if (status === "disapproved") {
    return { label: "Disapproved", cls: "border-red-500/30 bg-red-500/10 text-red-300", title };
  }
  if (status === "pending") {
    return { label: "Pending", cls: "border-sky-500/30 bg-sky-500/10 text-sky-300", title };
  }
  return { label: hasGmcRows ? "Unknown" : "No GMC Data", cls: "border-dark-accent bg-dark-accent text-white", title };
}

export function mergeGmcSummary(product: Product, gmcSummary: Record<string, any>): Product {
  const productId = (product as any).tdo_product_id;
  const key = productId == null ? "" : String(productId);
  return key && gmcSummary[key] ? { ...product, ...gmcSummary[key] } : product;
}

export function buildGmcTaskDescription(p: Product): string {
  const approvalInfo = getGmcApprovalInfo(p);
  const topReasons = (p.gmc_top_issues || []).slice(0, 6);
  const issueCodes = (p.gmc_top_codes || []).slice(0, 6);
  const lines: Array<string | null> = [
    `GMC approval issue for style ${p.style_number}`,
    "",
    "Product details:",
    `- Style: ${p.style_number}`,
    `- Vendor: ${p.vendor || "-"}`,
    `- GMC Status: ${approvalInfo.label}`,
    `- Retail Price: ${p.tdo_price != null ? `$${Number(p.tdo_price).toFixed(2)}` : "-"}`,
    p.product_url ? `- Product URL: ${p.product_url}` : null,
    "",
    "Shopping online counts:",
    `- Approved: ${p.gmc_shopping_approved_count || 0}`,
    `- Disapproved: ${p.gmc_shopping_disapproved_count || 0}`,
    `- Pending: ${p.gmc_shopping_pending_count || 0}`,
    `- Unknown: ${p.gmc_shopping_unknown_count || 0}`,
    `- Local inventory disapproved rows: ${p.gmc_local_disapproved_count || 0}`,
    "",
    "Top reasons:",
    ...(topReasons.length
      ? topReasons.map(issue => `- ${issue.description}: ${issue.count}`)
      : ["- No item-level reason found in the latest GMC report."]),
    "",
    "Issue codes:",
    ...(issueCodes.length
      ? issueCodes.map(code => `- ${code.code}: ${code.count}`)
      : ["- No issue codes found in the latest GMC report."]),
    "",
    "Task:",
    "- Review the product in Shopify/GMC and fix the listed approval issues.",
    "- Update the task with what was changed or why it cannot be fixed.",
  ];

  return lines.filter((line): line is string => line !== null).join("\n");
}

export function getPriceNote(p: Product): string | null {
  const tdo = Number(p.tdo_price);
  if (!Number.isFinite(tdo) || tdo <= 0) return null;

  const blockingStores = (["wdo", "kos", "im"] as const)
    .map((store) => {
      const price = Number((p as any)[`${store}_price`]);
      return Number.isFinite(price) && price >= tdo
        ? `${STORE_LABELS[store]} $${price.toFixed(2)}`
        : null;
    })
    .filter(Boolean) as string[];

  if (blockingStores.length === 0) return null;
  return `TDO not highest: ${blockingStores.join(", ")}`;
}

export function todayForPushHistory(): string {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function minPushHistoryDate(): string {
  const d = new Date();
  d.setDate(d.getDate() - 30);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function productReturnSizeRank(value: string | undefined): number {
  const raw = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!raw) return 999;
  if (["XXS", "2XS"].includes(raw)) return -1;
  if (raw === "XS") return 0;
  if (raw === "S") return 1;
  if (raw === "M") return 2;
  if (raw === "L") return 3;
  if (raw === "XL" || raw === "1XL") return 4;
  if (raw === "XXL") return 5;
  const xMatch = raw.match(/^(\d+)XL$/);
  if (xMatch) return 3 + Number(xMatch[1]);
  const xCount = raw.match(/^X+L$/)?.[0]?.match(/X/g)?.length || 0;
  if (xCount > 1) return 3 + xCount;
  const numeric = Number(raw.replace(/[^0-9.]/g, ""));
  return Number.isFinite(numeric) ? numeric : 999;
}

export function daysAgoForProductsISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
