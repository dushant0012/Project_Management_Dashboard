import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { ConfigurableRowModal, ConfigurableInfoCards, type RowModalInfoCardItem, type RowModalInfoCardPosition, type RowModalInfoCardSize, type RowModalInfoLayoutController } from "../data-workspace/ConfigurableRowModal";
import { PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";
import { api } from "../../lib/api";
import { connectedRecordKey } from "../customer-master/connectedCustomerFields";
import type { CustomPageTemplateType } from "../../lib/customPageTemplates";
import type { ColumnColorRule, RowModalContentCustomization, RowModalTabCustomization } from "../../features/dashboardCustomization";
import { useProductTaskTabs } from "./useProductTaskTabs";

const ConnectedReachoutsTab = React.lazy(() => import("../customer-master/ConnectedCustomerTabs").then(module => ({ default: module.ConnectedReachoutsTab })));
const customerTabFallback = <div className="grid min-h-[320px] place-items-center rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-400 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text3">Loading tab…</div>;

function DefaultRowInfoCards({
  row,
  layout,
  inlineInfoCardActions,
  canEdit = false,
  readOnlyHeaders = [],
  onSaveField,
}: {
  row: Record<string, any>;
  layout: RowModalInfoLayoutController;
  inlineInfoCardActions: boolean;
  canEdit?: boolean;
  readOnlyHeaders?: string[];
  onSaveField?: (header: string, value: string) => Promise<void>;
}) {
  const [editingHeader, setEditingHeader] = useState<string>("");
  const [draftValue, setDraftValue] = useState<string>("");
  const [savingHeader, setSavingHeader] = useState<string>("");

  const fields = layout.headers.filter(header => header && header !== "Source Sheet" && !header.startsWith("_"));

  const isMedia = (header: string, value: string) => {
    const clean = String(value || "").trim().split(/[?#]/)[0];
    return /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(clean) || (/image|photo|thumbnail|picture/i.test(header) && /^(https?:\/\/|www\.)/i.test(value));
  };

  const isUrl = (value: string) => /^(https?:\/\/|www\.)/i.test(String(value || "").trim());

  const handleStartEdit = (header: string, currentVal: string) => {
    if (!canEdit || readOnlyHeaders.includes(header) || !onSaveField) return;
    setEditingHeader(header);
    setDraftValue(currentVal);
  };

  const handleFinishEdit = async (header: string) => {
    if (savingHeader === header) return;
    if (draftValue === String(row[header] || "")) {
      setEditingHeader("");
      return;
    }
    setSavingHeader(header);
    try {
      if (onSaveField) {
        await onSaveField(header, draftValue);
      }
      setEditingHeader("");
    } catch {
      // keep editing
    } finally {
      setSavingHeader("");
    }
  };

  const snugSize = (header: string, value: string, isImg: boolean): RowModalInfoCardSize => {
    // Same header pill as the collection table, plus the move/hide controls
    // that sit at the card's top-right. Saved sizes below this clip the label.
    const pillWidth = Math.ceil(header.length * 8.4) + 22;
    const width = Math.max(168, Math.min(440, pillWidth + 76));
    const long = !isImg && (value.length > 80 || /[\r\n]/.test(value));
    return { width: long ? Math.max(width, 320) : width, height: isImg ? 112 : long ? 128 : 100 };
  };

  const items: RowModalInfoCardItem[] = fields.map(header => {
    const rawVal = row[header];
    const value = String(rawVal ?? "").trim();
    const isImg = isMedia(header, value);
    const isLink = isUrl(value) && !isImg;
    const href = value.startsWith("www.") ? `https://${value}` : value;
    const isEditing = editingHeader === header;
    const isSaving = savingHeader === header;
    const editable = canEdit && !readOnlyHeaders.includes(header) && Boolean(onSaveField);
    const size = snugSize(header, value, isImg);

    const content = (
      <article className="flex h-full min-w-0 flex-col rounded-xl border border-slate-200 bg-white px-2 py-2 dark:border-dark-border dark:bg-dark-bg2">
        <div
          data-card-drag-handle="true"
          className="flex min-w-0 cursor-grab select-none items-center pr-14 active:cursor-grabbing"
          title="Drag by header to move card"
        >
          <span title={header} className={`${PRODUCT_TABLE_HEADER_PILL} shrink-0 !min-w-max`}>
            {header}
          </span>
        </div>

        <div className="mt-2 min-h-0 flex-1 overflow-hidden pb-5 pr-5" data-prevent-card-drag="true">
          {isSaving ? <span className="mb-1 block text-[10px] font-semibold text-indigo-500 dark:text-indigo-300">Saving…</span> : null}
          {isEditing ? (
            <input
              autoFocus
              type="text"
              value={draftValue}
              onChange={e => setDraftValue(e.target.value)}
              onBlur={() => void handleFinishEdit(header)}
              onKeyDown={e => {
                if (e.key === "Enter") void handleFinishEdit(header);
                if (e.key === "Escape") setEditingHeader("");
              }}
              className="input-field h-8 w-full text-xs"
            />
          ) : isImg ? (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="mx-auto block h-11 w-11 overflow-hidden rounded-md border border-slate-200 bg-slate-100 dark:border-dark-border dark:bg-dark-bg3"
              title={header}
            >
              <img src={href} alt={header} className="h-full w-full object-cover" />
            </a>
          ) : isLink ? (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              title={value}
              aria-label={`Open ${header}`}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-indigo-200 bg-indigo-50 text-indigo-500 transition-colors hover:border-indigo-300 hover:bg-indigo-100 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"
            >
              <ExternalLink size={12} />
            </a>
          ) : (
            <div
              role={editable ? "button" : undefined}
              tabIndex={editable ? 0 : undefined}
              onClick={() => handleStartEdit(header, value)}
              onKeyDown={e => { if (editable && (e.key === "Enter" || e.key === " ")) handleStartEdit(header, value); }}
              title={value || undefined}
              className={`min-w-0 text-xs leading-5 text-dark-text2 ${value.length > 80 ? "line-clamp-3 whitespace-pre-wrap break-words" : "truncate"} ${editable ? "cursor-text rounded focus-visible:ring-2 focus-visible:ring-indigo-400/40" : ""}`}
            >
              {value || <span className="text-dark-text3">—</span>}
            </div>
          )}
        </div>
      </article>
    );

    return {
      id: header,
      label: header,
      defaultSize: size,
      content,
    };
  });

  const sizes = Object.fromEntries(items.map(item => {
    const snug = item.defaultSize || { width: 180, height: 88 };
    const saved = layout.sizes[item.id];
    return [item.id, {
      width: Math.max(snug.width, saved?.width || 0),
      height: Math.max(snug.height, saved?.height || 0),
    }];
  }));

  return (
    <ConfigurableInfoCards
      items={items}
      layout={{ ...layout, sizes }}
      freeform
      canvasMinHeight={460}
      className="p-3 bg-slate-50/50 dark:bg-dark-bg/40 rounded-2xl"
    />
  );
}

export interface CustomPageRecordModalProps {
  pageId?: string;
  sourceKey?: string;
  templateType?: CustomPageTemplateType;
  contextLabel?: string;
  recordTitle?: string;
  headerContent?: ReactNode;

  row: Record<string, any>;
  rows?: Array<Record<string, any>>;
  rowPosition?: number;
  rowCount?: number;
  onPreviousRow?: () => void;
  onNextRow?: () => void;
  onClose: () => void;

  headers?: string[];
  readOnlyHeaders?: string[];
  canEdit?: boolean;
  canConfigure?: boolean;

  /** Pre-defined info cards for the Info tab. If provided, they render in the freeform movable canvas. */
  infoCards?: RowModalInfoCardItem[];
  defaultInfoCardSizes?: Record<string, RowModalInfoCardSize>;

  /** Alternatively, a custom overview renderer that receives the freeform layout controller. */
  overviewContent?: ReactNode | ((openTab: (tabId: string) => void, layout: RowModalInfoLayoutController) => ReactNode);

  /** Reachouts tab content override, or defaults to connected reachouts. */
  reachoutsContent?: ReactNode;
  reachOutUsers?: Array<{ id: number; name: string }>;
  /** Work (reachouts) entries are team-owned row content, not source data, so a
   *  read-only source can still allow logging them. Defaults to `canEdit`. */
  reachoutsCanEdit?: boolean;
  workStatusConfig?: {
    value: string;
    options: string[];
    removableOptions?: string[];
    canEdit: boolean;
    onChange: (value: string) => Promise<void>;
    onDelete?: (value: string) => Promise<boolean>;
  };

  /** Tags tab content or catalog hooks */
  tagsContent?: ReactNode;
  loadTagCatalog?: () => Promise<any>;
  saveTagCatalog?: (categories: any[], selectedTags: string[], previousCategoryNames: string[]) => Promise<any>;

  /** Standard tab visibility toggles - allows any template to enable/disable tabs */
  showOverview?: boolean;
  showOverviewTab?: boolean;
  showReachoutsTab?: boolean;
  showTagsTab?: boolean;

  /** Optional explicit tab order: sorts tabs matching IDs in order */
  tabOrder?: string[];
  /** A shared layout for the tabs after the Overview: order, hidden ones, and ones shown inside the Overview. */
  tabLayout?: { id: string; place: "tab" | "overview"; hidden: boolean }[];

  /** Links the Task Management tabs to a record that has no custom page (e.g. an Ads record). */
  taskStyle?: string;
  /** Label for the built-in tags tab. Defaults to "Tags". */
  tagsTabLabel?: string;

  /** Additional template-specific tabs (e.g. SOP workflow, subtasks, batch queues, carrier logs) */
  extraTabs?: Array<{
    id: string;
    label: string;
    badge?: ReactNode;
    icon?: ReactNode;
    content: ReactNode | ((openTab: (tabId: string) => void) => ReactNode);
  }>;
  extraTabAccent?: "indigo" | "teal";
  initialTabId?: string;

  /** Additional layout & customization props */
  tabs?: RowModalTabCustomization[];
  columnColorRules?: Record<string, ColumnColorRule[]>;
  collectionStyle?: boolean;
  inlineInfoCardActions?: boolean;
  productStyle?: boolean;
  showCollectionTags?: boolean;
  directInfoEditing?: boolean;
  kpiColumns?: string[];
  onKpiColumnsChange?: (columns: string[]) => Promise<unknown> | unknown;

  /** Field editing & saving callbacks */
  onSaveField?: (header: string, value: string) => Promise<void>;
  onTabsChange?: (tabs: RowModalTabCustomization[]) => Promise<void>;
  onAddColumn?: (name: string, type: "dropdown" | "text" | "date" | "url", options: string[]) => Promise<void>;
  onColumnColorRulesChange?: (rules: Record<string, ColumnColorRule[]>) => Promise<void>;
  loadContent?: () => Promise<{ items: Record<string, { value: Record<string, any> }> }>;
  saveStoredContent?: (content: RowModalContentCustomization, value: Record<string, any>) => Promise<unknown>;
}

export function CustomPageRecordModal({
  pageId,
  sourceKey = "default",
  templateType = "custom",
  contextLabel,
  recordTitle,
  headerContent,
  row,
  rows,
  rowPosition,
  rowCount,
  onPreviousRow,
  onNextRow,
  onClose,
  headers = [],
  readOnlyHeaders = [],
  canEdit = true,
  canConfigure = true,
  infoCards,
  defaultInfoCardSizes = {},
  overviewContent,
  reachoutsContent,
  reachoutsCanEdit,
  reachOutUsers = [],
  workStatusConfig,
  tagsContent,
  loadTagCatalog,
  saveTagCatalog,
  extraTabs = [],
  extraTabAccent = "indigo",
  initialTabId = "overview",
  tabs,
  columnColorRules,
  collectionStyle = true,
  inlineInfoCardActions = templateType === "collection",
  productStyle = false,
  showCollectionTags,
  directInfoEditing = false,
  showOverview = true,
  showOverviewTab,
  showReachoutsTab,
  showTagsTab,
  tabOrder,
  tabLayout,
  taskStyle,
  tagsTabLabel,
  kpiColumns,
  onKpiColumnsChange,
  onSaveField,
  onTabsChange,
  onAddColumn,
  onColumnColorRulesChange,
  loadContent,
  saveStoredContent,
}: CustomPageRecordModalProps) {
  const resolvedShowOverview = showOverviewTab !== undefined ? showOverviewTab : showOverview;
  const resolvedShowReachouts = showReachoutsTab !== undefined ? showReachoutsTab : Boolean(reachoutsContent || pageId);
  const resolvedShowTags = showTagsTab !== undefined ? showTagsTab : Boolean(tagsContent || loadTagCatalog || showCollectionTags);
  const safeSourceKey = sourceKey || templateType || "default";
  const productTaskTabs = useProductTaskTabs(row, { pageId, sourceKey: safeSourceKey, recordTitle, taskStyle });
  const modalStorageKey = pageId ? `custom-page:${pageId}:modal-layout:${safeSourceKey}` : `custom-modal:${templateType}:${safeSourceKey}`;

  // Derive candidate card IDs
  const allCardIds = useMemo(() => {
    if (infoCards?.length) return infoCards.map(c => c.id);
    if (headers?.length) return headers.filter(h => h && h !== "Source Sheet" && !h.startsWith("_"));
    return Object.keys(row).filter(h => h && h !== "Source Sheet" && !h.startsWith("_"));
  }, [infoCards, headers, row]);

  // Synchronous localStorage hydration for zero-flicker card positions/sizes
  const [visibleCardIds, setVisibleCardIds] = useState<string[]>(() => {
    try {
      const cached = localStorage.getItem(`${modalStorageKey}:visible`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { /* ignore */ }
    return allCardIds;
  });

  const [cardSizes, setCardSizes] = useState<Record<string, RowModalInfoCardSize>>(() => {
    try {
      const cached = localStorage.getItem(`${modalStorageKey}:sizes`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed === "object") return { ...defaultInfoCardSizes, ...parsed };
      }
    } catch { /* ignore */ }
    return defaultInfoCardSizes;
  });

  const [cardPositions, setCardPositions] = useState<Record<string, RowModalInfoCardPosition>>(() => {
    try {
      const cached = localStorage.getItem(`${modalStorageKey}:positions`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed === "object") return parsed;
      }
    } catch { /* ignore */ }
    return {};
  });

  const [internalKpiColumns, setInternalKpiColumns] = useState<string[] | undefined>(() => {
    if (kpiColumns !== undefined) return kpiColumns;
    try {
      const cached = localStorage.getItem(`${modalStorageKey}:kpi`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch { /* ignore */ }
    return undefined;
  });

  // Sync workspace configs from API if pageId is present
  useEffect(() => {
    if (!pageId) return;
    let cancelled = false;
    void api.customPages.getWorkspace(pageId).then(({ config }) => {
      if (cancelled || !config) return;
      const savedFields = config.modal_fields_by_source?.[safeSourceKey];
      const savedSizes = config.modal_field_sizes_by_source?.[safeSourceKey];
      const savedPositions = config.modal_field_positions_by_source?.[safeSourceKey];
      const savedKpis = config.modal_kpis_by_source?.[safeSourceKey];

      if (Array.isArray(savedFields) && savedFields.length > 0) {
        setVisibleCardIds(savedFields);
        try { localStorage.setItem(`${modalStorageKey}:visible`, JSON.stringify(savedFields)); } catch { /* ignore */ }
      }
      if (savedSizes && typeof savedSizes === "object") {
        setCardSizes(prev => ({ ...prev, ...savedSizes }));
        try { localStorage.setItem(`${modalStorageKey}:sizes`, JSON.stringify(savedSizes)); } catch { /* ignore */ }
      }
      if (savedPositions && typeof savedPositions === "object") {
        setCardPositions(prev => ({ ...prev, ...savedPositions }));
        try { localStorage.setItem(`${modalStorageKey}:positions`, JSON.stringify(savedPositions)); } catch { /* ignore */ }
      }
      if (Array.isArray(savedKpis)) {
        setInternalKpiColumns(savedKpis);
        try { localStorage.setItem(`${modalStorageKey}:kpi`, JSON.stringify(savedKpis)); } catch { /* ignore */ }
      }
    }).catch(() => { /* keep local state on network error */ });
    return () => { cancelled = true; };
  }, [modalStorageKey, pageId, safeSourceKey]);

  // Persist KPI column changes
  const handleKpiColumnsChange = useCallback(async (newKpis: string[]) => {
    setInternalKpiColumns(newKpis);
    try { localStorage.setItem(`${modalStorageKey}:kpi`, JSON.stringify(newKpis)); } catch { /* ignore */ }
    if (onKpiColumnsChange) void onKpiColumnsChange(newKpis);
    if (!pageId) return;
    try {
      const { config } = await api.customPages.getWorkspace(pageId);
      const next = {
        ...config,
        modal_kpis_by_source: {
          ...(config?.modal_kpis_by_source || {}),
          [safeSourceKey]: newKpis,
        },
      };
      await api.customPages.saveWorkspace(pageId, next);
    } catch { /* ignore */ }
  }, [modalStorageKey, onKpiColumnsChange, pageId, safeSourceKey]);

  // Persist card visibility changes (e.g. from Customize view or card trash delete)
  const handleVisibleCardsChange = useCallback(async (newCards: string[]) => {
    setVisibleCardIds(newCards);
    try { localStorage.setItem(`${modalStorageKey}:visible`, JSON.stringify(newCards)); } catch { /* ignore */ }
    if (!pageId) return;
    try {
      const { config } = await api.customPages.getWorkspace(pageId);
      const next = {
        ...config,
        modal_fields_by_source: {
          ...(config?.modal_fields_by_source || {}),
          [safeSourceKey]: newCards,
        },
      };
      await api.customPages.saveWorkspace(pageId, next);
    } catch { /* ignore */ }
  }, [modalStorageKey, pageId, safeSourceKey]);

  // Persist card sizes
  const handleCardSizesChange = useCallback(async (newSizes: Record<string, RowModalInfoCardSize>) => {
    setCardSizes(newSizes);
    try { localStorage.setItem(`${modalStorageKey}:sizes`, JSON.stringify(newSizes)); } catch { /* ignore */ }
    if (!pageId) return;
    try {
      const { config } = await api.customPages.getWorkspace(pageId);
      const next = {
        ...config,
        modal_field_sizes_by_source: {
          ...(config?.modal_field_sizes_by_source || {}),
          [safeSourceKey]: newSizes,
        },
      };
      await api.customPages.saveWorkspace(pageId, next);
    } catch { /* ignore */ }
  }, [modalStorageKey, pageId, safeSourceKey]);

  // Persist card positions (after drag/dodge/reset)
  const handleCardPositionsChange = useCallback(async (newPositions: Record<string, RowModalInfoCardPosition>) => {
    setCardPositions(newPositions);
    try { localStorage.setItem(`${modalStorageKey}:positions`, JSON.stringify(newPositions)); } catch { /* ignore */ }
    if (!pageId) return;
    try {
      const { config } = await api.customPages.getWorkspace(pageId);
      const next = {
        ...config,
        modal_field_positions_by_source: {
          ...(config?.modal_field_positions_by_source || {}),
          [safeSourceKey]: newPositions,
        },
      };
      await api.customPages.saveWorkspace(pageId, next);
    } catch { /* ignore */ }
  }, [modalStorageKey, pageId, safeSourceKey]);

  // Default Info Canvas content if infoCards is provided, or automatically generate DefaultRowInfoCards
  const resolvedOverviewContent = useMemo(() => {
    if (overviewContent) return overviewContent;
    if (infoCards?.length) {
      return (_openTab: (tabId: string) => void, layout: RowModalInfoLayoutController) => (
        <ConfigurableInfoCards
          items={infoCards}
          layout={layout}
          freeform
          canvasMinHeight={460}
          className="p-3 bg-slate-50/50 dark:bg-dark-bg/40 rounded-2xl"
        />
      );
    }
    return (_openTab: (tabId: string) => void, layout: RowModalInfoLayoutController) => (
      <DefaultRowInfoCards
        row={row}
        layout={layout}
        inlineInfoCardActions={inlineInfoCardActions}
        canEdit={canEdit}
        readOnlyHeaders={readOnlyHeaders}
        onSaveField={onSaveField}
      />
    );
  }, [infoCards, overviewContent, row, canEdit, readOnlyHeaders, onSaveField, inlineInfoCardActions]);

  // Record identity for reachouts
  const rowId = String(row._row_id || row.id || row["Order Number"] || row.Order || row.Style || "record");
  const recordKey = `${pageId || "page"}:${safeSourceKey}:${rowId}`;
  const reachoutRecordKey = templateType === "ads" ? recordKey : connectedRecordKey(row, recordKey);

  // Build standard Reachouts tab
  const standardReachoutsTab = useMemo(() => {
    if (reachoutsContent) return { id: "reachouts", label: "Work", content: reachoutsContent };
    if (pageId) {
      return {
        id: "reachouts",
        label: "Work",
        content: (
          <Suspense fallback={customerTabFallback}>
            <ConnectedReachoutsTab
              row={row}
              recordKey={reachoutRecordKey}
              pageId={pageId}
              sourceKey={safeSourceKey}
              rowId={rowId}
              allowedAssignees={reachOutUsers}
              canEdit={reachoutsCanEdit ?? canEdit}
              workStatus={workStatusConfig}
            />
          </Suspense>
        ),
      };
    }
    return null;
  }, [reachoutsContent, pageId, row, reachoutRecordKey, safeSourceKey, rowId, reachOutUsers, canEdit, reachoutsCanEdit, workStatusConfig]);

  // Build standard Tags tab if custom tagsContent is provided
  const standardTagsTab = useMemo(() => {
    if (tagsContent) return { id: "tags", label: "Tags", content: tagsContent };
    return null;
  }, [tagsContent]);

  // Combine tabs: Info is primary, then Reachouts, Tags, and extra tabs
  const combinedExtraTabs = useMemo(() => {
    const list: Array<{
      id: string;
      label: string;
      badge?: ReactNode;
      icon?: ReactNode;
      content: ReactNode | ((openTab: (tabId: string) => void) => ReactNode);
    }> = [];

    if (resolvedShowReachouts && standardReachoutsTab) {
      list.push(standardReachoutsTab);
    }
    if (resolvedShowTags && standardTagsTab) {
      list.push(standardTagsTab);
    }
    list.push(...extraTabs);
    list.push(...productTaskTabs);

    if (tabOrder && tabOrder.length > 0) {
      list.sort((a, b) => {
        const indexA = tabOrder.indexOf(a.id);
        const indexB = tabOrder.indexOf(b.id);
        if (indexA !== -1 && indexB !== -1) return indexA - indexB;
        if (indexA !== -1) return -1;
        if (indexB !== -1) return 1;
        return 0;
      });
    }

    return list;
  }, [resolvedShowReachouts, standardReachoutsTab, resolvedShowTags, standardTagsTab, extraTabs, productTaskTabs, tabOrder]);

  const effectiveHeaders = headers.length > 0 ? headers : allCardIds;
  const effectiveRows = rows?.length ? rows : [row];
  const noop = async () => undefined;

  // If a custom tags tab is included in combinedExtraTabs, disable builtin-tags to avoid duplication
  const hasCustomTagsTab = Boolean(standardTagsTab || extraTabs.some(t => t.id === "tags" || t.id === "builtin-tags"));
  const effectiveShowCollectionTags = !hasCustomTagsTab && resolvedShowTags && (showCollectionTags ?? Boolean(loadTagCatalog));

  return (
    <ConfigurableRowModal
      tabTitle={`${pageId || templateType}:${safeSourceKey}`}
      templateType={templateType}
      contextLabel={contextLabel || templateType}
      recordTitle={recordTitle}
      headerContent={headerContent}
      row={row}
      rows={effectiveRows}
      headers={effectiveHeaders}
      canEdit={canEdit}
      canConfigure={canConfigure}
      showAddTool={false}
      uniformBlueTabs
      readOnlyHeaders={readOnlyHeaders}
      rowPosition={rowPosition}
      rowCount={rowCount}
      onPreviousRow={onPreviousRow}
      onNextRow={onNextRow}
      onClose={onClose}
      tabs={tabs || []}
      columnColorRules={columnColorRules || {}}
      initialTabId={initialTabId}
      showOverview={resolvedShowOverview}
      extraTabAccent={extraTabAccent}
      extraTabs={combinedExtraTabs}
      tabLayout={tabLayout}
      overviewAvailableColumns={allCardIds}
      overviewColumns={visibleCardIds}
      overviewFieldSizes={cardSizes}
      overviewFieldPositions={cardPositions}
      onOverviewColumnsChange={handleVisibleCardsChange}
      onOverviewFieldSizesChange={handleCardSizesChange}
      onOverviewFieldPositionsChange={handleCardPositionsChange}
      overviewContent={resolvedOverviewContent}
      loadTagCatalog={loadTagCatalog}
      saveTagCatalog={saveTagCatalog}
      loadContent={loadContent}
      saveStoredContent={saveStoredContent}
      onSaveField={onSaveField || noop}
      onTabsChange={onTabsChange || noop}
      onAddColumn={onAddColumn || noop}
      onColumnColorRulesChange={onColumnColorRulesChange || noop}
      collectionStyle={collectionStyle}
      productStyle={productStyle}
      showCollectionTags={effectiveShowCollectionTags}
      builtinTagsLabel={tagsTabLabel}
      directInfoEditing={directInfoEditing}
      kpiColumns={internalKpiColumns ?? kpiColumns}
      onKpiColumnsChange={handleKpiColumnsChange}
    />
  );
}
