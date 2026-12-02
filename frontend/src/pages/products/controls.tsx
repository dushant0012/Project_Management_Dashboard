import { resolveColumnColors, type ColumnColors } from "../../lib/columnColors";
import { cloneElement, isValidElement, Children, useMemo, type FC, type ReactNode } from "react";
import { Check, Trash2, X } from "lucide-react";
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
import {
  placeTdoStatusAfterStock,
  customLabelDraftId,
  normalizeProductColumnOrder,
  windowDays,
  soldFieldForWindow,
  formatLocalDate,
  normalizeDailyPageviews,
  normalizeDailySold,
  normalizeDailyReturns,
  formatCostMultiplier,
  adminLinkForProduct,
  parseTagList,
  tagKey,
  sameTags,
  diffTags,
  readableList,
  getStatusInfo,
  getTdoChannelStatusInfo,
  getInventoryIssueInfo,
  getGmcApprovalInfo,
  mergeGmcSummary,
  buildGmcTaskDescription,
  getPriceNote,
  todayForPushHistory,
  minPushHistoryDate,
  productReturnSizeRank,
  daysAgoForProductsISO,
} from "./logic";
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

export const PriceInputWithModifiers: FC<PriceInputWithModifiersProps> = ({
  value,
  onChange,
  placeholder,
  heightClass = "h-9",
  widthClass = "w-full",
  theme,
  pctMod,
  setPctMod,
  addMod,
  setAddMod,
  onApplyPct,
  onApplyAdd,
  disabled
}) => {
  const themeColors = theme === "indigo" ? {
    text: "text-indigo-300",
    bg: "bg-indigo-500/10",
    border: "border-indigo-500/20",
    hoverBg: "hover:bg-indigo-500/25",
    focusBorder: "focus-within:border-indigo-500/50"
  } : theme === "amber" ? {
    text: "text-amber-300",
    bg: "bg-amber-500/10",
    border: "border-amber-500/20",
    hoverBg: "hover:bg-amber-500/25",
    focusBorder: "focus-within:border-amber-500/50"
  } : {
    text: "text-emerald-300",
    bg: "bg-emerald-500/10",
    border: "border-emerald-500/20",
    hoverBg: "hover:bg-emerald-500/25",
    focusBorder: "focus-within:border-emerald-500/50"
  };

  return (
    <div className={`flex ${heightClass} ${widthClass} items-center rounded-lg border border-dark-border2 bg-dark-bg3 ${themeColors.focusBorder} transition-colors overflow-hidden ${disabled ? "pointer-events-none" : ""}`}>
      <input
        type="number"
        min="0"
        step="0.01"
        value={value}
        readOnly={disabled}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-xs text-dark-text outline-none focus:ring-0 focus:outline-none"
      />
      <div className="flex h-full items-center gap-1 border-l border-dark-border/40 bg-dark-bg2/40 px-1.5 shrink-0 select-none">
        <div className="flex items-center gap-0.5">
          <input
            type="text"
            value={pctMod}
            readOnly={disabled}
            onChange={e => {
              const val = e.target.value.replace(/[^0-9.-]/g, "");
              setPctMod(val);
            }}
            className={`w-6 bg-transparent text-center text-[10px] font-bold ${themeColors.text} outline-none focus:underline`}
            title="Percentage modifier"
          />
          <button
            type="button"
            onClick={onApplyPct}
            disabled={disabled}
            className={`rounded ${themeColors.bg} border ${themeColors.border} px-1 py-0.5 text-[9px] font-bold ${themeColors.text} ${themeColors.hoverBg}`}
            title="Apply percentage"
          >
            %
          </button>
        </div>

        <div className="h-4 w-px bg-dark-border/40" />

        <div className="flex items-center gap-0.5">
          <span className="text-[9px] font-semibold text-dark-text3">+</span>
          <input
            type="text"
            value={addMod}
            readOnly={disabled}
            onChange={e => {
              const val = e.target.value.replace(/[^0-9.-]/g, "");
              setAddMod(val);
            }}
            className={`w-6 bg-transparent text-center text-[10px] font-bold ${themeColors.text} outline-none focus:underline`}
            title="Flat modifier"
          />
          <button
            type="button"
            onClick={onApplyAdd}
            disabled={disabled}
            className={`rounded ${themeColors.bg} border ${themeColors.border} px-1 py-0.5 text-[9px] font-bold ${themeColors.text} ${themeColors.hoverBg}`}
            title="Apply flat amount"
          >
            +
          </button>
        </div>
      </div>
    </div>
  );
};

export const TagPrefixSelectorColumn: FC<TagPrefixSelectorColumnProps> = ({
  title,
  themeColor,
  prefix,
  allTags,
  exactTags,
  hiddenTags = [],
  selectedTags,
  removeTags = [],
  onToggleRemoveTag,
  onToggleTag,
  onToggleAll,
  onDeleteTagOption,
  showAllControl = true,
  customInput,
  disabled,
  scrollOptions
}) => {
  const exactTagKeys = useMemo(() => new Set((exactTags || []).map(tagKey)), [exactTags]);
  const hiddenTagKeys = useMemo(() => new Set(hiddenTags.map(tagKey)), [hiddenTags]);
  const filteredOptions = useMemo(() => {
    if (exactTags) return exactTags.filter(t => !shouldHideBulkTagOption(t) && !hiddenTagKeys.has(tagKey(t)));
    if (prefix) {
      return allTags.filter(t => !shouldHideBulkTagOption(t) && t.toLowerCase().startsWith(prefix.toLowerCase()) && !hiddenTagKeys.has(tagKey(t)));
    }
    return allTags.filter(t => !shouldHideBulkTagOption(t) && !BULK_CURATED_TAG_PREFIXES.some(item => t.toLowerCase().startsWith(item)) && !hiddenTagKeys.has(tagKey(t)));
  }, [allTags, exactTags, hiddenTagKeys, prefix]);

  const selectedInThisCategory = useMemo(() => {
    if (exactTags) return selectedTags.filter(t => !shouldHideBulkTagOption(t) && exactTagKeys.has(tagKey(t)));
    if (prefix) {
      return selectedTags.filter(t => !shouldHideBulkTagOption(t) && t.toLowerCase().startsWith(prefix.toLowerCase()));
    }
    return selectedTags.filter(t => !shouldHideBulkTagOption(t) && !BULK_CURATED_TAG_PREFIXES.some(item => t.toLowerCase().startsWith(item)));
  }, [exactTagKeys, exactTags, selectedTags, prefix]);

  const colorThemes = {
    indigo: {
      text: "text-indigo-300",
      accent: "text-indigo-500 focus:ring-indigo-500/30",
      border: "border-indigo-500/20 hover:border-indigo-500/40",
      bg: "bg-indigo-500/5",
    },
    emerald: {
      text: "text-emerald-300",
      accent: "text-emerald-500 focus:ring-emerald-500/30",
      border: "border-emerald-500/20 hover:border-emerald-500/40",
      bg: "bg-emerald-500/5",
    },
    fuchsia: {
      text: "text-fuchsia-300",
      accent: "text-fuchsia-500 focus:ring-fuchsia-500/30",
      border: "border-fuchsia-500/20 hover:border-fuchsia-500/40",
      bg: "bg-fuchsia-500/5",
    },
    cyan: {
      text: "text-cyan-300",
      accent: "text-cyan-500 focus:ring-cyan-500/30",
      border: "border-cyan-500/20 hover:border-cyan-500/40",
      bg: "bg-cyan-500/5",
    }
  };

  const theme = colorThemes[themeColor];

  const allShownOptions = useMemo(() => {
    const list = [...filteredOptions];
    selectedInThisCategory.forEach(tag => {
      if (!hiddenTagKeys.has(tagKey(tag)) && !list.some(item => tagKey(item) === tagKey(tag))) {
        list.push(tag);
      }
    });
    return list;
  }, [filteredOptions, hiddenTagKeys, selectedInThisCategory]);

  const isAllSelected = allShownOptions.length > 0 && selectedInThisCategory.length === allShownOptions.length;

  return (
    <div className={`flex flex-col rounded-md border border-dark-border bg-dark-bg px-3 py-3 ${disabled ? "pointer-events-none" : ""}`}>
      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-dark-border/40 pb-1.5 shrink-0">
        <div className={`text-xs font-bold ${theme.text}`}>{title}</div>
        {false && showAllControl && allShownOptions.length > 0 && (
          <button
            type="button"
            onClick={() => onToggleAll(!isAllSelected)}
            className="rounded border border-dark-border px-1.5 py-0.5 text-[9px] font-semibold text-dark-text3 hover:text-dark-text2 hover:border-dark-border2 transition-colors"
          >
            {isAllSelected ? "Clear" : "All"}
          </button>
        )}
      </div>

      <div className={`${scrollOptions ? "max-h-[580px] overflow-y-auto pr-1 custom-scrollbar" : "overflow-visible"} space-y-1.5`}>
        {allShownOptions.length === 0 ? (
          <div className="text-[10px] italic text-dark-text3 p-1">No tags available</div>
        ) : (
          allShownOptions.map(option => {
            const optionKey = tagKey(option);
            const isSelected = selectedTags.some(tag => tagKey(tag) === optionKey);
            const isMarkedForRemoval = removeTags.some(tag => tagKey(tag) === optionKey);
            const canMarkForRemoval = isSelected && Boolean(onToggleRemoveTag);
            return (
              <label
                key={option}
                className={`grid min-h-9 cursor-pointer grid-cols-[auto_minmax(0,1fr)_1.75rem_1.75rem] items-center gap-2 rounded border ${isMarkedForRemoval ? "border-red-500/50 bg-red-500/10" : theme.border} bg-dark-bg2 px-2 py-1.5 text-[11px] text-dark-text2 transition-colors ${isSelected ? theme.bg : ""}`}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => onToggleTag(option)}
                  className={`h-3.5 w-3.5 rounded bg-dark-bg3 border-dark-border ${theme.accent} focus:ring-0 focus:ring-offset-0`}
                />
                <span className={`min-w-0 leading-4 break-words ${isMarkedForRemoval ? "text-red-200 line-through decoration-red-300/70" : ""}`}>{option}</span>
                {canMarkForRemoval ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onToggleRemoveTag?.(option);
                    }}
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded border text-[10px] font-bold transition-colors ${isMarkedForRemoval ? "border-red-400/60 bg-red-600 text-white" : "border-red-500/40 bg-red-500/15 text-red-200 hover:bg-red-500/25"}`}
                    title={isMarkedForRemoval ? "Cancel remove" : "Mark this tag to remove"}
                  >
                    {isMarkedForRemoval ? <Check size={12} /> : <X size={12} />}
                  </button>
                ) : (
                  <span aria-hidden="true" className="h-7 w-7" />
                )}
                {onDeleteTagOption ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onDeleteTagOption(option);
                    }}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-red-500/30 bg-red-500/10 text-red-300 opacity-70 transition-colors hover:bg-red-500/20 hover:text-red-100 hover:opacity-100"
                    title="Delete row from tag list"
                  >
                    <Trash2 size={12} />
                  </button>
                ) : (
                  <span aria-hidden="true" className="h-7 w-7" />
                )}
              </label>
            );
          })
        )}
      </div>

      {customInput && <div className="mt-2 pt-2 border-t border-dark-border/45 shrink-0">{customInput}</div>}
    </div>
  );
};

/** Keep the controls inside the label pill, including labels beside extra buttons. */
function leadInsidePill(node: ReactNode, control: ReactNode): ReactNode {
  let placed = false;
  const visit = (children: ReactNode): ReactNode => Children.map(children, child => {
    if (placed || !isValidElement<any>(child)) return child;
    const props = child.props as { className?: string; children?: ReactNode };
    if (props.className?.split(/\s+/).includes("tc-pill")) {
      placed = true;
      return cloneElement(child, {}, <>{control}{props.children}</>);
    }
    return props.children == null ? child : cloneElement(child, {}, visit(props.children));
  });
  const content = visit(node);
  return placed ? content : <>{control}{node}</>;
}

export function ColumnOrderedTr({ children, columnPresetView, columnOrder, columnColors, renderColorControl, ...props }: any) {
  const activeColumnOrder = columnPresetView === "tag" ? ["bulkEdit", "image", "style", "vendor", "tags"] as ProductColumnKey[] : columnOrder;
  const orderIndex = new Map<ProductColumnKey, number>(activeColumnOrder.map((key, index) => [key, index]));
  const cells = Children.toArray(children).filter(Boolean) as any[];
  const ordered = cells
    .map((child, index: number) => {
      const key = child?.props?.["data-col"] || child?.props?.dataCol;
      return { child, index, key };
    })
    .sort((a, b) => {
      const ai: number = orderIndex.has(a.key) ? (orderIndex.get(a.key) as number) : Number.MAX_SAFE_INTEGER;
      const bi: number = orderIndex.has(b.key) ? (orderIndex.get(b.key) as number) : Number.MAX_SAFE_INTEGER;
      return ai === bi ? (a.index as number) - (b.index as number) : ai - bi;
    })
    .map(({ child, key }) => {
      if (!isValidElement<any>(child) || !key || ["bulkEdit", "image"].includes(key)) return child;
      if (renderColorControl) {
        const control = renderColorControl(key, child.props.label || key);
        return child.type === "th"
          ? cloneElement(child, { className: `group/th ${child.props.className || ""}` }, <div className="flex items-center justify-center gap-1">{leadInsidePill(child.props.children, control)}</div>)
          : cloneElement(child, { colorControl: control });
      }
      if (child.type !== "td") return child;
      const value = productCellText(child.props.children);
      const colors = resolveColumnColors(columnColors?.[key], value);
      const fill = colors?.pillColor;
      const contrast = fill && /^#[0-9a-f]{6}$/i.test(fill) ? (parseInt(fill.slice(1,3),16)*.299 + parseInt(fill.slice(3,5),16)*.587 + parseInt(fill.slice(5,7),16)*.114 > 160 ? "#17243E" : "#FFFFFF") : undefined;
      if (!fill && !colors?.textColor) return cloneElement(child, { "data-color-value": value },
        typeof child.props.children === "string" || typeof child.props.children === "number"
          ? <span data-cell-value>{child.props.children}</span> : child.props.children);
      return cloneElement(child, {
        "data-color-value": value,
        className: `${child.props.className || ""} ${colors?.textColor || contrast ? "custom-column-text" : ""} ${fill ? "custom-column-background" : ""}`,
        style: { ...child.props.style, "--column-text-color": colors?.textColor || contrast, "--column-pill-color": fill },
      }, <div data-cell-value>{fill ? <div className="custom-column-pill table-value-pill" style={{ backgroundColor: fill, borderColor: fill }}>{child.props.children}</div> : child.props.children}</div>);
    });
  return <tr {...props}>{ordered}</tr>;
}

/** Read the displayed label, excluding SVG icons and tooltip metadata. */
export function productCellText(node: any): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(productCellText).join("").trim();
  if (!isValidElement<any>(node) || node.type === "svg" || node.props["aria-hidden"]) return "";
  if (node.type === "input") return String(node.props.value ?? "");
  return productCellText(node.props.children);
}
