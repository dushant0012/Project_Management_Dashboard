import { PopupHeader } from "../ui/PopupHeader";
import { inventoryColumns, type InventoryTableConfig } from "../inventory/InventoryTable";
import { InventoryBuilderSetup, type InventoryBuilderConfig } from "../inventory/InventoryBuilderSetup";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUpDown, Check, ChevronDown, ClipboardList, Database, FileText, Layers, Link2, PackageX, Pin, PinOff, Plus, RefreshCw, Search, Sheet, SlidersHorizontal, TableProperties, Trash2, Truck, Users, X } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { OOS_COLUMNS, OOS_PINNED_COLUMNS } from "./oosTemplateCell";
import {
  SELECTABLE_CUSTOM_PAGE_TEMPLATES,
  genericCustomPageTemplateDefinition,
  getCustomPageTemplate,
  type CustomPageTemplateType,
} from "../../lib/customPageTemplates";
import { orderCollectionColumns } from "./collectionColumnOrder";
import { DEFAULT_KLAVIYO_CHARTS, type ChartSpec } from "./KlaviyoTemplateCharts";
import { PRODUCT_TEMPLATE_SELECTABLE_COLUMNS, PRODUCT_TEMPLATE_SELECTABLE_COLUMN_SET, PRODUCT_TEMPLATE_SHARED_COLUMN } from "./productTemplateColumns";
import { CustomPageSourceTemplatePicker } from "./CustomPageSourceTemplatePicker";
import { CustomPageTabColumnMapper } from "./CustomPageTabColumnMapper";
import { adaptiveChartSpecs } from "../../lib/customPagePresentationDefaults";
import { ResizableModalFrame } from "./ResizableModalFrame";
import { BUILT_IN_CUSTOM_PAGE_DATA_SOURCES, SELECTABLE_CUSTOM_PAGE_DATA_SOURCES, getCustomPageDataSourceOptions } from "../../lib/customPageDataSources";
import { OrderConnectionModal } from "./order-management/OrderConnectionModal";
import { ORDER_QUEUES, orderManagementApi } from "./order-management/orderManagementApi";
import { SourceChangeConfirmDialog } from "./SourceChangeConfirmDialog";
import { expandSheetSources, extractGoogleSpreadsheetId, hasVisibleSheetTab } from "../../lib/customPageSheetSources";
import { InventoryUpdateTemplateSetup } from "./inventory-update/InventoryUpdateTemplateSetup";

interface CustomPageBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  onBack?: () => void;
  onSuccess: (newPageId: string) => void;
  initialPage?: {
    id: string;
    title: string;
    template_type: CustomPageTemplateType;
    data_source_id?: string;
    source_type: "sheet" | "database";
    sources: Array<{ id: string; sheet_url: string; tab_name: string; label: string }>;
    available_columns: string[];
    filter_config: { columns: string[]; default_filters: Record<string, string> };
    database_config: DatabaseConfig | null;
    tools_config: { search: boolean; filter: boolean; table: boolean; columns: boolean; sorting: boolean; pagination: boolean };
  } | null;
}

type SourceDraft = {
  key: string;
  id?: string;
  sheetUrl: string;
  tabName: string;
  availableTabs: string[];
  selectedTabs: string[];
  fetching: boolean;
  loadedUrl: string;
};

type DatabaseColumnType = "text" | "number" | "date" | "url" | "boolean";
type DatabaseColumn = { key: string; name: string; type: DatabaseColumnType; ui_type?: "dropdown" | "text" | "number" | "boolean" | "emoji" | "color" | "date" | "url"; options?: string[]; required: boolean; filterable: boolean; persisted?: boolean };
type DatabaseConfig = { columns: Array<Omit<DatabaseColumn, "key">>; default_filters: Record<string, string> };
type InitialDatabaseInput = "manual" | "api";
type SheetColumnProfile = { name: string; type: string; confidence: number; sample_count: number; unique_count: number };
type ConnectionCatalog = Awaited<ReturnType<typeof api.customPages.getConnectionCatalog>>;
type ExistingConnection = Awaited<ReturnType<typeof api.customPages.listConnections>>[number];
type ShippingDependencies = Awaited<ReturnType<typeof api.customPageShipping.getDependencies>>;
type ProductTabDraft = { id: string; label: string; columns: string[] };
type ReachOutUser = { id: number; name: string; email: string };

const newSource = (): SourceDraft => ({
  key: `source-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  sheetUrl: "",
  tabName: "Sheet1",
  availableTabs: [],
  selectedTabs: [],
  fetching: false,
  loadedUrl: "",
});

const newDatabaseColumn = (filterable = false): DatabaseColumn => ({
  key: `column-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  name: "",
  type: "text",
  required: false,
  filterable,
  persisted: false,
});

const shippingDatabaseColumns = (): DatabaseColumn[] => [
  { key: "shipping-shipment-id", name: "Shipment ID", type: "text", required: true, filterable: false },
  { key: "shipping-order-number", name: "Order Number", type: "text", required: true, filterable: true },
  { key: "shipping-queue", name: "Shipping Queue", type: "text", required: false, filterable: true },
  { key: "shipping-ship-by", name: "Ship-by Date", type: "date", required: false, filterable: true },
  { key: "shipping-status", name: "Shipping Status", type: "text", required: false, filterable: true },
];

const CUSTOM_PAGE_PROVIDER_SYNC_EVENT = "custom-page:provider-sync-complete";
const CREATION_SYNC_BUDGET_MS = 15_000;

async function withinCreationSyncBudget<T>(promise: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Initial data is still syncing in the background.");
  let timer = 0;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("Initial data is still syncing in the background.")), remaining);
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}

async function getConnectionRunWithRetry(pageId: string, connectionId: string, runId: string) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await api.customPages.getConnectionRun(pageId, connectionId, runId);
    } catch (reason) {
      if (!(reason instanceof ApiError) || reason.status !== 404 || attempt === 2) throw reason;
      await new Promise(resolve => window.setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  throw new Error("The data sync could not be started.");
}

async function syncProviderConnectionAndWait(pageId: string, connection: { id: string }, queuedRunId?: string) {
  const started = queuedRunId ? { id: queuedRunId } : await api.customPages.startConnectionSync(pageId, connection.id);
  let lastRows = -1;
  let lastNotifiedRows = 0;
  let lastNotifiedAt = 0;
  const deadline = Date.now() + 20 * 60_000;
  while (true) {
    const run = await getConnectionRunWithRetry(pageId, connection.id, started.id);
    const rows = Number(run.rows_read || 0);
    if (rows !== lastRows) {
      lastRows = rows;
      // Provider rows are committed in bounded batches. Refresh after a
      // meaningful batch instead of issuing a table request for every poll.
      const now = Date.now();
      if (rows > 0 && rows - lastNotifiedRows >= 1_000 && now - lastNotifiedAt >= 2_000) {
        lastNotifiedRows = rows;
        lastNotifiedAt = now;
        window.dispatchEvent(new CustomEvent(CUSTOM_PAGE_PROVIDER_SYNC_EVENT, { detail: { pageId } }));
      }
    }
    if (run.status === "success") {
      // Always fetch the final row count, including providers with fewer than
      // 1,000 records or a last partial batch.
      window.dispatchEvent(new CustomEvent(CUSTOM_PAGE_PROVIDER_SYNC_EVENT, { detail: { pageId } }));
      return run;
    }
    if (run.status === "failed") throw new Error(run.error_message || "A data provider could not be synchronized.");
    if (Date.now() >= deadline) throw new Error("The data provider is still running. Check Sync history before retrying.");
    await new Promise(resolve => window.setTimeout(resolve, 700));
  }
}

async function syncProviderConnectionsInBackground(
  pageId: string,
  connections: Array<{ id: string }>,
  sequential = false,
  queuedRuns: Record<string, string> = {},
) {
  const monitor = async (connection: { id: string }) => {
    try {
      await syncProviderConnectionAndWait(pageId, connection, queuedRuns[connection.id]);
    } catch {
      // The backend run stores the actionable error for Sync history. A failed
      // enrichment must not prevent the remaining providers from completing.
    }
  };
  if (sequential) {
    for (const connection of connections) await monitor(connection);
    return;
  }
  await Promise.allSettled(connections.map(monitor));
}

async function prepareFirstProductBatch(pageId: string, connections: Array<{ id: string; config?: Record<string, any> }>) {
  const hasRows = async () => (await api.customPages.getData(pageId, { page: 1, limit: 1, filters: {} })).total_rows > 0;
  const errors: string[] = [];
  const primary = connections.find(connection => connection.config?.provider_id === "shopify.products") || connections[0];
  if (primary) {
    try {
      // A small local-database batch makes the page usable immediately. The
      // complete provider run starts after navigation and continues in back.
      await api.customPages.syncConnection(pageId, primary.id, false, true);
      if (await hasRows()) return;
    } catch (reason: any) {
      errors.push(reason?.message || "The first Products batch could not be prepared.");
    }
  }
  for (const connection of connections) {
    try {
      const started = await api.customPages.startConnectionSync(pageId, connection.id);
      while (true) {
        const run = await getConnectionRunWithRetry(pageId, connection.id, started.id);
        if (Number(run.rows_read || 0) > 0 && await hasRows()) return;
        if (run.status === "failed") { errors.push(run.error_message || "A Products provider could not be synchronized."); break; }
        if (run.status === "success") { if (await hasRows()) return; break; }
        await new Promise(resolve => window.setTimeout(resolve, 500));
      }
    } catch (reason: any) {
      errors.push(reason?.message || "A Products provider could not be synchronized.");
    }
  }
  throw new Error(errors[0] || "No Products data is available yet. Check the selected connections and try again.");
}

export const CustomPageBuilderModal: React.FC<CustomPageBuilderModalProps> = props => {
  if (!props.isOpen) return null;
  const orderPage = ["order", "dispatch"].includes(props.initialPage?.data_source_id || props.initialPage?.template_type || "");
  const onSuccess = (id: string) => {
    window.dispatchEvent(new Event("custom-page:configuration-changed"));
    props.onSuccess(id);
  };
  if (orderPage && props.initialPage) return <OrderConnectionModal initialPage={props.initialPage} onClose={props.onClose} onSuccess={onSuccess} />;
  return <GenericCustomPageBuilderModal {...props} onSuccess={onSuccess} />;
};

const GenericCustomPageBuilderModal: React.FC<CustomPageBuilderModalProps> = ({ isOpen, onClose, onBack, onSuccess, initialPage }) => {
  const submitInFlight = useRef(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const sourceChangeConfirmed = useRef(false);
  const [inventorySetup, setInventorySetup] = useState<InventoryBuilderConfig>({});
  const [title, setTitle] = useState("");
  const [templateType, setTemplateType] = useState<CustomPageTemplateType>("custom");
  const [selectedDataSourceId, setSelectedDataSourceId] = useState("");
  const [orderSheetUrl, setOrderSheetUrl] = useState("");
  const [orderColumns, setOrderColumns] = useState<string[]>([]);
  const [orderPreviewLoading, setOrderPreviewLoading] = useState(false);
  const isOrderSource = ["order", "dispatch"].includes(selectedDataSourceId);
  const [sourceType, setSourceType] = useState<"sheet" | "database">("database");
  const [sources, setSources] = useState<SourceDraft[]>([newSource()]);
  const [databaseColumns, setDatabaseColumns] = useState<DatabaseColumn[]>([]);
  const [defaultFilters, setDefaultFilters] = useState<Record<string, string>>({});
  const [sheetColumns, setSheetColumns] = useState<string[]>([]);
  const [sheetFilterColumns, setSheetFilterColumns] = useState<string[]>([]);
  const [prefetchedColumns, setPrefetchedColumns] = useState<Record<string, string[]>>({});
  const [prefetchedProfiles, setPrefetchedProfiles] = useState<Record<string, SheetColumnProfile[]>>({});
  const [sheetColumnProfiles, setSheetColumnProfiles] = useState<SheetColumnProfile[]>([]);
  const prefetchingTabs = useRef(new Set<string>());
  const [openTabsSourceKey, setOpenTabsSourceKey] = useState<string | null>(null);
  const tabsDropdownRef = useRef<HTMLDivElement>(null);
  const [filterConfigTouched, setFilterConfigTouched] = useState(false);
  const [loadingColumns, setLoadingColumns] = useState(false);
  const [tools, setTools] = useState({ search: true, filter: true, table: true, columns: true, sorting: true, pagination: true });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [sourceChangeConfirmOpen, setSourceChangeConfirmOpen] = useState(false);
  const [initialDatabaseInput, setInitialDatabaseInput] = useState<InitialDatabaseInput>("manual");
  const [initialApiUrl, setInitialApiUrl] = useState("");
  const [initialApiRecordsPath, setInitialApiRecordsPath] = useState("");
  const [initialApiAuth, setInitialApiAuth] = useState<"none" | "bearer" | "api_key">("none");
  const [initialApiSecret, setInitialApiSecret] = useState("");
  const [initialApiSchedule, setInitialApiSchedule] = useState(60);
  const [connectionCatalog, setConnectionCatalog] = useState<ConnectionCatalog | null>(null);
  const [connectionCatalogLoading, setConnectionCatalogLoading] = useState(false);
  const connectionCatalogRequested = useRef(false);
  const connectionCatalogRequest = useRef<Promise<ConnectionCatalog> | null>(null);
  const [existingConnections, setExistingConnections] = useState<ExistingConnection[]>([]);
  const [shippingDependencies, setShippingDependencies] = useState<ShippingDependencies | null>(null);
  const [shippingDependenciesLoading, setShippingDependenciesLoading] = useState(false);
  const [shippingDependenciesError, setShippingDependenciesError] = useState("");
  const [quickSetupTemplate, setQuickSetupTemplate] = useState<CustomPageTemplateType | null>(null);
  const [selectedProviders, setSelectedProviders] = useState<string[]>([]);
  const [selectedCollectionColumns, setSelectedCollectionColumns] = useState<string[]>([]);
  const [collectionSemrushSheetUrl, setCollectionSemrushSheetUrl] = useState("");
  const [productTabs, setProductTabs] = useState<ProductTabDraft[]>([]);
  const [sopSelectedTabIds, setSopSelectedTabIds] = useState<string[]>([]);
  const [sopActiveParent, setSopActiveParent] = useState<"overview" | "new_overview" | "main">("overview");
  const [sopActiveChild, setSopActiveChild] = useState("");
  const [pinnedColumnsByTab, setPinnedColumnsByTab] = useState<Record<string, string[]>>({});
  const [productColumnSearch, setProductColumnSearch] = useState("");
  const [productSheetEnabled, setProductSheetEnabled] = useState(false);
  const [productSheetUrl, setProductSheetUrl] = useState("");
  const [productSheetTab, setProductSheetTab] = useState("Sheet1");
  const [adsSheetColumns, setAdsSheetColumns] = useState<string[]>([]);
  const [adsSheetLoading, setAdsSheetLoading] = useState(false);
  const [klaviyoSheets, setKlaviyoSheets] = useState([
    { sheetUrl: "", tabName: "Sheet1", label: "Sheet 1" },
  ]);
  const [chartSpecs, setChartSpecs] = useState<ChartSpec[]>(DEFAULT_KLAVIYO_CHARTS);
  const [chartsEnabled, setChartsEnabled] = useState(false);
  const [kpiCardsEnabled, setKpiCardsEnabled] = useState(false);
  const [selectedKpiColumns, setSelectedKpiColumns] = useState<string[]>([]);
  const [klaviyoSheetColumns, setKlaviyoSheetColumns] = useState<string[]>([]);
  const [presetStores, setPresetStores] = useState<string[]>([]);
  const [presetSchedule, setPresetSchedule] = useState(0);
  const [reachOutUsers, setReachOutUsers] = useState<ReachOutUser[]>([]);
  const [selectedReachOutUserIds, setSelectedReachOutUserIds] = useState<number[]>([]);
  const [reachOutUserSearch, setReachOutUserSearch] = useState("");
  const [reachOutUsersLoading, setReachOutUsersLoading] = useState(false);
  const [reachOutUsersReady, setReachOutUsersReady] = useState(false);
  const [reachOutUsersError, setReachOutUsersError] = useState("");
  const activeReachOutUserIds = new Set(reachOutUsers.map(user => user.id));
  const unavailableReachOutUserIds = selectedReachOutUserIds.filter(id => !activeReachOutUserIds.has(id));
  const collectionQuickSetup = quickSetupTemplate === "collection";
  const productsQuickSetup = quickSetupTemplate === "products";
  const klaviyoQuickSetup = quickSetupTemplate === "klaviyo";
  const singleSheetQuickSetup = quickSetupTemplate === "audit";
  const auditTemplateQuickSetup = quickSetupTemplate === "audit";
  const adsQuickSetup = quickSetupTemplate === "ads";
  const sopQuickSetup = quickSetupTemplate === "sop";
  const shippingTemplate = selectedDataSourceId === "shipping";
  const dispatchSource = selectedDataSourceId === "dispatch";
  const workfolioSource = selectedDataSourceId === "workfolio";
  const listingSource = selectedDataSourceId === "listing";
  const managedSource = dispatchSource || workfolioSource || listingSource;
  const inventoryUpdateTemplate = ["inventory_update", "inventory"].includes(selectedDataSourceId);
  const oosTemplate = selectedDataSourceId === "oos";
  const setCollectionQuickSetup = (enabled: boolean) => setQuickSetupTemplate(enabled ? "collection" : current => current === "collection" ? null : current);
  const setProductsQuickSetup = (enabled: boolean) => setQuickSetupTemplate(enabled ? "products" : current => current === "products" ? null : current);

  const klaviyoSheetKey = JSON.stringify(klaviyoSheets.map(source => [source.sheetUrl.trim(), source.tabName.trim()]));
  useEffect(() => {
    if (!chartsEnabled || selectedDataSourceId !== "klaviyo") return;
    const sheets = klaviyoSheets.filter(source => /^https:\/\/docs\.google\.com\/spreadsheets\//.test(source.sheetUrl.trim()) && source.tabName.trim());
    if (!sheets.length) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api.customPages.previewSheetColumns(sheets.map((source, index) => ({ id: `klaviyo-${index}`, sheet_url: source.sheetUrl.trim(), tab_name: source.tabName.trim(), label: source.label })))
        .then(result => { if (!cancelled) setKlaviyoSheetColumns(result.headers || []); })
        .catch(() => undefined);
    }, 600);
    return () => { cancelled = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartsEnabled, selectedDataSourceId, klaviyoSheetKey]);
  const chartColumnOptions = Array.from(new Set([...klaviyoSheetColumns, ...sheetColumns, ...databaseColumns.map(column => column.name)].filter(Boolean)));
  // Same loose matching as the backend (_match_header): case/punctuation-insensitive, then "contains".
  const chartHeaderKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const matchChartColumn = (name: string) => {
    const wanted = chartHeaderKey(name);
    if (!wanted) return "";
    return chartColumnOptions.find(column => chartHeaderKey(column) === wanted)
      || chartColumnOptions.filter(column => chartHeaderKey(column).includes(wanted)).sort((a, b) => a.length - b.length)[0]
      || "";
  };
  const chartColumnKey = chartColumnOptions.join("|");
  useEffect(() => {
    if (!chartsEnabled || !chartColumnOptions.length) return;
    // Snap the prefilled names onto the Sheet's real headers so what is saved is what the Sheet has.
    setChartSpecs(current => current.map(spec => ({ ...spec, x: matchChartColumn(spec.x) || spec.x, y: spec.y.map(name => matchChartColumn(name) || name) })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartsEnabled, chartColumnKey]);
  const chartSourceSchema = sourceType === "database"
    ? databaseColumns
    : sheetColumnProfiles.length ? sheetColumnProfiles : sheetColumns.map(name => ({ name, type: "text" }));
  const chartSchemaKey = chartSourceSchema.map(column => `${column.name}:${column.type}`).join("|");
  useEffect(() => {
    if (!chartsEnabled || !["custom", "klaviyo"].includes(String(templateType)) || !chartSourceSchema.some(column => column.name.trim())) return;
    const available = new Set(chartSourceSchema.map(column => column.name));
    setChartSpecs(current => {
      const compatible = current.length > 0 && current.every(spec => available.has(spec.x) && spec.y.some(column => available.has(column)));
      if (compatible) return current;
      const generated = adaptiveChartSpecs(chartSourceSchema);
      return generated.length ? generated : current;
    });
    // chartSchemaKey changes only when the selected source schema changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartsEnabled, templateType, chartSchemaKey]);
  const chartColumnWarning = (name: string) => chartColumnOptions.length && name.trim() && !matchChartColumn(name) ? <span className="mt-1 block text-[9px] text-amber-500">Not found in the Sheet columns</span> : null;
  const updateChartSpec = (index: number, patch: Partial<ChartSpec>) => setChartSpecs(current => current.map((spec, specIndex) => specIndex === index ? { ...spec, ...patch } : spec));

  const numericKpiColumnOptions = useMemo(() => {
    if (sourceType === "database") {
      return databaseColumns
        .filter(column => column.type === "number")
        .map(column => column.name.trim())
        .filter(Boolean);
    }
    if (sheetColumnProfiles.length) {
      return sheetColumnProfiles
        .filter(column => ["number", "integer", "currency", "percentage"].includes(String(column.type).toLowerCase()))
        .map(column => column.name.trim())
        .filter(Boolean);
    }
    if (sheetColumns.length) {
      return sheetColumns.filter(name => /(qty|quantity|count|price|cost|amount|total|rate|percent|fee|score|revenue|sales|units|inventory)/i.test(name));
    }
    return [];
  }, [sourceType, databaseColumns, sheetColumnProfiles, sheetColumns]);

  const prefetchedKey = (source: SourceDraft, tabName = source.tabName) => `${source.key}|${source.sheetUrl.trim()}|${tabName}`;
  const selectedPrefetchedColumns = (nextSources: SourceDraft[]) => {
    const selected = nextSources.flatMap(source => (source.selectedTabs.length ? source.selectedTabs : [source.tabName]).map(tabName => prefetchedColumns[prefetchedKey(source, tabName)]));
    if (!selected.length || selected.some(columns => !columns)) return null;
    return Array.from(new Set(selected.flat()));
  };
  const selectedPrefetchedProfiles = (nextSources: SourceDraft[]) => {
    const selected = nextSources.flatMap(source => (source.selectedTabs.length ? source.selectedTabs : [source.tabName]).map(tabName => prefetchedProfiles[prefetchedKey(source, tabName)]));
    if (!selected.length || selected.some(columns => !columns)) return [];
    const merged = new Map<string, SheetColumnProfile>();
    selected.flat().forEach(column => {
      const existing = merged.get(column.name);
      merged.set(column.name, existing && existing.type !== column.type ? { ...column, type: "text", confidence: Math.min(existing.confidence, column.confidence) } : (existing || column));
    });
    return Array.from(merged.values());
  };
  const tabsForFilterColumn = (column: string) => sources.flatMap((source, sourceIndex) =>
    source.selectedTabs
      .filter(tabName => (prefetchedColumns[prefetchedKey(source, tabName)] || []).includes(column))
      .map(tabName => sources.length > 1 ? `Sheet ${sourceIndex + 1} · ${tabName}` : tabName),
  );

  useEffect(() => {
    if (!openTabsSourceKey) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!tabsDropdownRef.current?.contains(event.target as Node)) setOpenTabsSourceKey(null);
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    return () => document.removeEventListener("pointerdown", closeOnOutsideClick);
  }, [openTabsSourceKey]);

  useEffect(() => {
    if (!isOpen) return;
    setError("");
    setSourceChangeConfirmOpen(false);
    setOrderSheetUrl("");
    setOrderColumns([]);
    sourceChangeConfirmed.current = false;
    setOpenTabsSourceKey(null);
    setSelectedReachOutUserIds([]);
    setChartsEnabled(false);
    setChartSpecs(DEFAULT_KLAVIYO_CHARTS);
    setKpiCardsEnabled(false);
    setSelectedKpiColumns([]);
    if (initialPage) {
      setQuickSetupTemplate(null);
      setInitialDatabaseInput("manual");
      const initialDatabaseColumns = (initialPage.database_config?.columns || []).filter(column => initialPage.template_type !== "collection" || column.name !== "Vendor");
      setTitle(initialPage.title);
      setTemplateType(initialPage.template_type || "collection");
      setSelectedDataSourceId(initialPage.data_source_id || initialPage.template_type || "manual");
      setSourceType(initialPage.source_type || "sheet");
      setSources(initialPage.sources.length ? initialPage.sources.map(source => ({ key: source.id, id: source.id, sheetUrl: source.sheet_url, tabName: source.tab_name, availableTabs: [], selectedTabs: [source.tab_name], fetching: false, loadedUrl: "" })) : [newSource()]);
      setDatabaseColumns(initialDatabaseColumns.length ? initialDatabaseColumns.map(column => ({ ...column, key: `column-${Math.random().toString(36).slice(2)}`, persisted: true })) : [newDatabaseColumn()]);
      setDefaultFilters(initialPage.source_type === "database" ? (initialPage.database_config?.default_filters || {}) : (initialPage.filter_config?.default_filters || {}));
      setSheetColumns(initialPage.available_columns || []);
      setSheetColumnProfiles([]);
      setPrefetchedColumns({});
      setPrefetchedProfiles({});
      setSheetFilterColumns(initialPage.filter_config?.columns || []);
      setFilterConfigTouched(true);
      setTools(initialPage.tools_config);
      setCollectionQuickSetup((initialPage.data_source_id || initialPage.template_type) === "collection" && initialPage.source_type === "database");
      setSelectedCollectionColumns(initialDatabaseColumns.map(column => column.name));
    } else {
      setTitle(""); setTemplateType("custom"); setSelectedDataSourceId(""); setSourceType("database"); setSources([newSource()]); setDatabaseColumns([]); setDefaultFilters({}); setSheetColumns([]); setSheetFilterColumns([]); setPrefetchedColumns({}); setPrefetchedProfiles({}); setSheetColumnProfiles([]); prefetchingTabs.current.clear(); setFilterConfigTouched(false);
      setInitialDatabaseInput("manual"); setInitialApiUrl(""); setInitialApiRecordsPath(""); setInitialApiAuth("none"); setInitialApiSecret(""); setInitialApiSchedule(60);
      setCollectionQuickSetup(false); setProductsQuickSetup(false); setSelectedProviders([]); setExistingConnections([]); setSelectedCollectionColumns([]); setCollectionSemrushSheetUrl(""); setProductTabs([]); setSopSelectedTabIds([]); setSopActiveParent("overview"); setSopActiveChild(""); setPinnedColumnsByTab({}); setProductColumnSearch(""); setProductSheetEnabled(false); setProductSheetUrl(""); setProductSheetTab("Sheet1"); setAdsSheetColumns([]); setAdsSheetLoading(false); setKlaviyoSheets([{ sheetUrl: "", tabName: "Sheet1", label: "Sheet 1" }]); setPresetSchedule(0);
      setTools({ search: true, filter: true, table: true, columns: true, sorting: true, pagination: true });
    }
    setInventorySetup({});
    setReachOutUserSearch("");
  }, [isOpen, initialPage]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setReachOutUsersReady(false);
    setReachOutUsersLoading(true);
    setReachOutUsersError("");
    void Promise.all([
      api.customPages.listReachOutUsers(),
      initialPage ? api.customPages.getWorkspace(initialPage.id) : Promise.resolve({ config: {} as Record<string, any> }),
    ]).then(([directory, workspace]) => {
      if (cancelled) return;
      setReachOutUsers(directory.users || []);
      if (initialPage) {
        setInventorySetup({inventory_tables:workspace.config.inventory_tables,inventory_dashboard:workspace.config.inventory_dashboard,inventory_extra_tabs:workspace.config.inventory_extra_tabs});
        const savedAudience = workspace.config?.reach_out_user_ids ?? [];
        if (!Array.isArray(savedAudience) || savedAudience.some((id: unknown) => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)) {
          throw new Error("Saved page access could not be verified. Contact an administrator before changing this page.");
        }
        setSelectedReachOutUserIds([...new Set<number>(savedAudience)]);
        const savedCharts = Array.isArray(workspace.config?.charts) ? workspace.config.charts : [];
        setChartsEnabled(savedCharts.length > 0);
        if (savedCharts.length) setChartSpecs(savedCharts);
        const savedKpi = workspace.config?.kpi_cards;
        setKpiCardsEnabled(Boolean(savedKpi?.enabled));
        setSelectedKpiColumns(Array.isArray(savedKpi?.columns) ? savedKpi.columns : []);
      }
      setReachOutUsersReady(true);
    }).catch(requestError => {
      if (!cancelled) setReachOutUsersError(requestError?.message || "Could not load users from the account directory.");
    }).finally(() => { if (!cancelled) setReachOutUsersLoading(false); });
    return () => { cancelled = true; };
  }, [initialPage, isOpen]);

  const loadConnectionCatalog = useCallback(async () => {
    if (connectionCatalog) return connectionCatalog;
    if (connectionCatalogRequest.current) return connectionCatalogRequest.current;
    setConnectionCatalogLoading(true);
    const request = api.customPages.getConnectionCatalog();
    connectionCatalogRequest.current = request;
    try {
      const catalog = await request;
      setConnectionCatalog(catalog);
      const preferredStore = catalog.stores.find(store => store.value.toLowerCase() === "tdo") || catalog.stores[0];
      if (preferredStore) setPresetStores(current => current.length ? current : [preferredStore.value]);
      return catalog;
    } finally {
      connectionCatalogRequest.current = null;
      setConnectionCatalogLoading(false);
    }
  }, [connectionCatalog]);

  useEffect(() => {
    if (!isOpen || connectionCatalog || connectionCatalogLoading || connectionCatalogRequested.current) return;
    connectionCatalogRequested.current = true;
    void loadConnectionCatalog().catch(() => { connectionCatalogRequested.current = false; });
  }, [connectionCatalog, connectionCatalogLoading, isOpen, loadConnectionCatalog]);

  useEffect(() => {
    if (!isOpen || !initialPage) return;
    api.customPages.listConnections(initialPage.id).then(connections => {
      setExistingConnections(connections);
      const providerConnections = connections.filter(connection => connection.config?.provider_id);
      setSelectedProviders(providerConnections.map(connection => String(connection.config.provider_id)));
      setPresetStores([...new Set(providerConnections.map(connection => String(connection.config?.store || "")).filter(Boolean))]);
      setCollectionSemrushSheetUrl(String(providerConnections.find(connection => connection.config?.sheet_url)?.config?.sheet_url || ""));
    }).catch(() => setExistingConnections([]));
  }, [isOpen, initialPage]);

  useEffect(() => {
    if (!isOpen || !shippingTemplate) return;
    let cancelled = false;
    setShippingDependencies(null);
    setShippingDependenciesLoading(true);
    setShippingDependenciesError("");
    void api.customPageShipping.getDependencies()
      .then(result => { if (!cancelled) setShippingDependencies(result); })
      .catch(reason => {
        if (cancelled) return;
        setShippingDependencies(null);
        setShippingDependenciesError(reason instanceof Error ? reason.message : "Could not check Shipping dependencies.");
      })
      .finally(() => { if (!cancelled) setShippingDependenciesLoading(false); });
    return () => { cancelled = true; };
  }, [isOpen, shippingTemplate]);

  useEffect(() => {
    if (sourceType !== "sheet") return;
    sources.forEach(source => {
      const spreadsheetId = extractGoogleSpreadsheetId(source.sheetUrl);
      if (!spreadsheetId || source.fetching || source.loadedUrl === source.sheetUrl) return;
      const key = source.key;
      setSources(current => current.map(item => item.key === key ? { ...item, fetching: true, loadedUrl: item.sheetUrl } : item));
      api.customSheets.getTabs(spreadsheetId)
        .then(result => {
          const tabs = result.tabs || [];
          const capabilities = getCustomPageTemplate(selectedDataSourceId)?.capabilities;
          const fixedSheetTab = capabilities?.fixedSheetTab;
          const defaultSheetTabs = capabilities?.defaultSheetTabs || [];
          const availableDefaultTabs = defaultSheetTabs.filter(tab => tabs.includes(tab));
          setSources(current => current.map(item => item.key === key ? {
            ...item,
            availableTabs: tabs,
            tabName: fixedSheetTab || (tabs.includes(item.tabName) ? item.tabName : (tabs[0] || item.tabName)),
            selectedTabs: availableDefaultTabs.length
              ? availableDefaultTabs
              : fixedSheetTab
              ? (tabs.includes(fixedSheetTab) ? [fixedSheetTab] : [])
              : item.selectedTabs.filter(tab => tabs.includes(tab)).length
              ? item.selectedTabs.filter(tab => tabs.includes(tab))
              : tabs.slice(0, 1),
          } : item));
          if (fixedSheetTab && !tabs.includes(fixedSheetTab)) setError(`This Google Sheet does not contain the required ${fixedSheetTab} tab.`);
        })
        .catch(() => setSources(current => current.map(item => item.key === key ? { ...item, availableTabs: [] } : item)))
        .finally(() => setSources(current => current.map(item => item.key === key ? { ...item, fetching: false } : item)));
    });
  }, [sources, sourceType, selectedDataSourceId]);

  useEffect(() => {
    if (!isOpen || sourceType !== "sheet") return;
    sources.forEach(source => {
      if (!source.sheetUrl.trim()) return;
      if (!extractGoogleSpreadsheetId(source.sheetUrl) || source.fetching || source.loadedUrl !== source.sheetUrl) return;
      const selectedTabs = expandSheetSources([source], true).map(item => item.tab_name);
      selectedTabs.forEach(tabName => {
        const cacheKey = prefetchedKey(source, tabName);
        if (prefetchedColumns[cacheKey] || prefetchingTabs.current.has(cacheKey)) return;
        prefetchingTabs.current.add(cacheKey);
        api.customPages.previewSheetColumns([{ id: source.id, sheet_url: source.sheetUrl.trim(), tab_name: tabName, label: tabName }])
          .then(preview => {
            setPrefetchedColumns(current => ({ ...current, [cacheKey]: preview.headers || [] }));
            setPrefetchedProfiles(current => ({ ...current, [cacheKey]: preview.columns || [] }));
          })
          .catch(() => undefined)
          .finally(() => prefetchingTabs.current.delete(cacheKey));
      });
    });
  }, [isOpen, sourceType, sources, prefetchedColumns]);

  useEffect(() => {
    if (!isOpen || sourceType !== "sheet" || filterConfigTouched) return;
    const headers = selectedPrefetchedColumns(sources);
    if (!headers) return;
    const profiles = selectedPrefetchedProfiles(sources);
    setSheetColumns(headers);
    setSheetColumnProfiles(profiles);
    setSheetFilterColumns(selectedDataSourceId === "audit" ? ["Main Category", "Subcategory", "Priority"] : []);
    setFilterConfigTouched(true);
  }, [isOpen, sourceType, sources, prefetchedColumns, prefetchedProfiles, filterConfigTouched, selectedDataSourceId]);

  useEffect(() => {
    if (!isOpen || sourceType !== "sheet" || filterConfigTouched || loadingColumns) return;
    const ready = sources.length > 0 && sources.every(source =>
      extractGoogleSpreadsheetId(source.sheetUrl) && hasVisibleSheetTab(source) && !source.fetching
    );
    if (!ready) return;
    const timer = window.setTimeout(() => {
      const sourcePayload = expandSheetSources(sources, true);
      setLoadingColumns(true);
      api.customPages.previewSheetColumns(sourcePayload)
        .then(result => {
          setSheetColumns(result.headers || []);
          setSheetColumnProfiles(result.columns || []);
          setSheetFilterColumns(selectedDataSourceId === "audit" ? ["Main Category", "Subcategory", "Priority"] : []);
          setFilterConfigTouched(true);
        })
        .catch(requestError => setError(requestError?.message || "Failed to load Google Sheet columns."))
        .finally(() => setLoadingColumns(false));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [isOpen, sourceType, sources, filterConfigTouched, loadingColumns, selectedDataSourceId]);

  if (!isOpen) return null;

  const updateSource = (key: string, patch: Partial<SourceDraft>) => setSources(current => current.map(source => source.key === key ? { ...source, ...patch } : source));
  const updateDatabaseColumn = (key: string, patch: Partial<DatabaseColumn>) => setDatabaseColumns(current => current.map(column => column.key === key ? { ...column, ...patch } : column));
  const toggleTool = (name: keyof typeof tools, checked: boolean) => setTools(current => ({ ...current, [name]: checked }));
  const presetForTemplate = (type: CustomPageTemplateType) => {
    const definition = getCustomPageTemplate(type);
    return connectionCatalog?.page_presets.find(preset =>
      preset.id === definition?.capabilities.presetId || preset.template_type === type,
    );
  };
  const collectionPreset = presetForTemplate("collection");
  const productsPreset = presetForTemplate("products");
  const klaviyoPreset = presetForTemplate("klaviyo");
  const availableTemplateDefinitions = [
    ...SELECTABLE_CUSTOM_PAGE_TEMPLATES,
    ...(connectionCatalog?.templates || [])
      .filter(template => !getCustomPageTemplate(template.id))
      .map(template => genericCustomPageTemplateDefinition(template.id, template.label)),
  ].filter(template => initialPage || template.id !== "order");
  const selectedTemplatePreset = ["order", "shipping", "workfolio", "listing", "inventory_update", "inventory", "oos", "manual"].includes(selectedDataSourceId) ? undefined : presetForTemplate(selectedDataSourceId);
  const selectInventoryUpdate = (sourceId = "inventory_update") => {
    setSelectedDataSourceId(sourceId);
    setCollectionQuickSetup(false);
    setQuickSetupTemplate(null);
    setSourceType("database");
    setInitialDatabaseInput("manual");
    setDatabaseColumns([{ ...newDatabaseColumn(true), name: "Style", required: true }]);
    setPinnedColumnsByTab({ all: ["Style"] });
    setDefaultFilters({});
    setError("");
  };
  const selectShippingTemplate = () => {
    setSelectedDataSourceId("shipping");
    setTemplateType("shipping");
    setCollectionQuickSetup(false);
    setQuickSetupTemplate(null);
    setSourceType("database");
    setInitialDatabaseInput("manual");
    setDatabaseColumns(shippingDatabaseColumns());
    setDefaultFilters({});
    setError("");
  };
  const selectWorkfolioSource = () => {
    setSelectedDataSourceId("workfolio");
    setQuickSetupTemplate(null);
    setSourceType("database");
    setInitialDatabaseInput("manual");
    setDatabaseColumns([]);
    setDefaultFilters({});
    setError("");
  };
  const selectDispatchSource = () => {
    setSelectedDataSourceId("dispatch");
    setTemplateType("dispatch");
    setCollectionQuickSetup(false);
    setQuickSetupTemplate(null);
    setSourceType("sheet");
    setSources([newSource()]);
    setOrderColumns([]);
    setInitialDatabaseInput("manual");
    setDatabaseColumns([]);
    setDefaultFilters({});
    setError("");
  };
  const selectListingSource = () => {
    setSelectedDataSourceId("listing");
    setQuickSetupTemplate(null);
    setSourceType("database");
    setInitialDatabaseInput("manual");
    setDatabaseColumns([]);
    setDefaultFilters({});
    setError("");
  };
  const selectOosTemplate = () => {
    setSelectedDataSourceId("oos");
    setTemplateType("oos");
    setQuickSetupTemplate(null);
    setSourceType("database");
    setInitialDatabaseInput("manual");
    setDatabaseColumns(OOS_COLUMNS.map(column => ({ ...newDatabaseColumn(column.filterable), ...column })));
    setPinnedColumnsByTab({ all: [...OOS_PINNED_COLUMNS] });
    setDefaultFilters({});
    setError("");
  };
  const managedOverviewLabel = ["klaviyo", "ads", "sop"].includes(String(quickSetupTemplate)) ? "Overview" : "Info";
  const enableTemplateQuickSetup = async (type: CustomPageTemplateType) => {
    setSelectedDataSourceId(type);
    const definition = getCustomPageTemplate(type);
    const fixedSheetTab = definition?.capabilities.fixedSheetTab;
    const defaultSheetTabs = definition?.capabilities.defaultSheetTabs || [];
    if (fixedSheetTab || definition?.capabilities.sheetQuickSetup) {
      const source = newSource();
      setQuickSetupTemplate(type);
      setSourceType("sheet");
      setSources([{ ...source, tabName: fixedSheetTab || defaultSheetTabs[0] || "", selectedTabs: fixedSheetTab ? [fixedSheetTab] : [...defaultSheetTabs] }]);
      setSheetColumns([]);
      setSheetFilterColumns([...definition.capabilities.defaultFilterColumns]);
      setPinnedColumnsByTab({ all: [...definition.capabilities.stickyColumns].slice(0, definition.capabilities.stickyColumnCount) });
      setDefaultFilters({});
      setFilterConfigTouched(false);
      setError("");
      return;
    }
    let preset = presetForTemplate(type);
    if (!preset) {
      try {
        const catalog = await loadConnectionCatalog();
        preset = catalog.page_presets.find(item =>
          item.id === definition?.capabilities.presetId || item.template_type === type,
        );
      } catch (requestError: any) {
        setError(requestError?.message || "Could not load template quick setup. Please try again.");
        return;
      }
    }
    if (!preset?.default_providers.length) return setError(`${definition?.label || "Template"} quick setup is not available for this account.`);
    setQuickSetupTemplate(type);
    setSourceType("database");
    setProductSheetEnabled(false);
    setProductSheetUrl("");
    setProductSheetTab("Sheet1");
    setAdsSheetColumns([]);
    setInitialDatabaseInput("manual");
    setDefaultFilters({});
    const orderedColumns = type === "collection" ? orderCollectionColumns(preset.columns, column => column.name) : preset.columns;
    setDatabaseColumns(orderedColumns.map(column => ({ ...column, key: `column-${Math.random().toString(36).slice(2)}` })));
    setSelectedCollectionColumns(orderedColumns.map(column => column.name));
    setSelectedProviders(preset.default_providers);
    const defaultManagedColumns = type === "products"
      ? orderedColumns.map(column => column.name).filter(column => PRODUCT_TEMPLATE_SELECTABLE_COLUMN_SET.has(column))
      : orderedColumns.map(column => column.name).filter(column => column !== preset.shared_key_column);
    const configuredTabs = (preset.default_tabs || []).map((tab, index) => ({
      ...tab,
      id: type === "sop" ? tab.id : index === 0 ? "overview" : tab.id,
      label: type === "sop" ? tab.label : index === 0 ? (["klaviyo", "ads"].includes(String(type)) ? "Overview" : "Info") : tab.label,
      columns: type === "sop"
        ? tab.columns.filter(column => column !== preset.shared_key_column)
        : tab.columns.length ? tab.columns : defaultManagedColumns,
    }));
    setProductTabs(configuredTabs);
    if (type === "sop") {
      const overviewTabs = configuredTabs.filter(tab => !tab.id.startsWith("main_") && !tab.id.startsWith("new_overview_"));
      setSopSelectedTabIds(configuredTabs.map(tab => tab.id));
      setSopActiveParent("overview");
      setSopActiveChild(overviewTabs[0]?.id || "");
    } else {
      setSopSelectedTabIds([]);
      setSopActiveParent("overview");
      setSopActiveChild("");
    }
    setPinnedColumnsByTab({
      all: (definition?.capabilities.stickyColumns || []).filter(column => configuredTabs.some(tab =>
        column === preset.shared_key_column || tab.columns.includes(column),
      )),
    });
    if (definition?.capabilities.managedTabs && !preset.default_tabs?.length) {
      setProductTabs([{ id: "overview", label: ["klaviyo", "ads"].includes(String(type)) ? "Overview" : "Info", columns: defaultManagedColumns }]);
      setPinnedColumnsByTab({ all: [] });
    }
    setProductColumnSearch("");
    setError("");
  };
  const selectDataSource = (sourceId: string) => {
    if (["inventory_update", "inventory"].includes(sourceId)) {
      selectInventoryUpdate(sourceId);
      return;
    }
    if (sourceId === "manual") {
      setSelectedDataSourceId("manual");
      setCollectionQuickSetup(false);
      setQuickSetupTemplate(null);
      setSourceType("sheet");
      setError("");
      return;
    }
    if (sourceId === "order" && !initialPage) {
      setSelectedDataSourceId("order");
      setTemplateType("order");
      setCollectionQuickSetup(false);
      setQuickSetupTemplate(null);
      setSourceType("sheet");
      setSources([newSource()]);
      setOrderColumns([]);
      setError("");
      return;
    }
    if (sourceId === "shipping") {
      selectShippingTemplate();
      return;
    }
    if (sourceId === "dispatch") {
      selectDispatchSource();
      return;
    }
    if (sourceId === "workfolio") {
      setCollectionQuickSetup(false);
      selectWorkfolioSource();
      return;
    }
    if (sourceId === "listing") {
      setCollectionQuickSetup(false);
      selectListingSource();
      return;
    }
    if (sourceId === "oos") {
      setCollectionQuickSetup(false);
      selectOosTemplate();
      return;
    }
    setCollectionQuickSetup(sourceId === "collection");
    void enableTemplateQuickSetup(sourceId);
  };
  const initialDataSourceId = initialPage?.data_source_id || initialPage?.template_type || "manual";
  const dataSourceChanged = Boolean(initialPage && selectedDataSourceId !== initialDataSourceId);
  const catalogSources = getCustomPageDataSourceOptions(connectionCatalog?.data_sources || SELECTABLE_CUSTOM_PAGE_DATA_SOURCES);
  const createPageSources = initialPage
    ? catalogSources
    : catalogSources.filter(source => !["manual", "work_orders", "product_errors", "order"].includes(source.id));
  const managedCreateSourceIds = new Set(["dispatch", "shipping"]);
  const dataSourceOptions = !initialPage
    ? [...createPageSources, ...BUILT_IN_CUSTOM_PAGE_DATA_SOURCES.filter(source => managedCreateSourceIds.has(source.id) && !createPageSources.some(item => item.id === source.id))]
    : createPageSources;
  const currentDataSourceLabel = dataSourceOptions.find(source => source.id === initialDataSourceId)?.label || initialDataSourceId;
  const nextDataSourceLabel = dataSourceOptions.find(source => source.id === selectedDataSourceId)?.label || selectedDataSourceId;
  const configuringNewSource = !initialPage || dataSourceChanged;
  const quickSetup = quickSetupTemplate !== null;
  const quickSetupDefinition = getCustomPageTemplate(quickSetupTemplate);
  const quickSetupPreset = quickSetupTemplate ? presetForTemplate(quickSetupTemplate) : undefined;
  const quickSetupUsesManagedTabs = Boolean(quickSetupDefinition?.capabilities.managedTabs);
  const allowManagedColumnReuse = Boolean(quickSetupDefinition?.capabilities.allowColumnReuseAcrossTabs);
  const quickSetupSharedKey = quickSetupPreset?.shared_key_column || quickSetupDefinition?.capabilities.sharedKeyColumn || "";
  const managedSelectableColumns = databaseColumns
    .filter(column => quickSetupTemplate === "products" ? PRODUCT_TEMPLATE_SELECTABLE_COLUMN_SET.has(column.name) : column.name !== quickSetupSharedKey)
    .filter(column => !productColumnSearch.trim() || column.name.toLocaleLowerCase().includes(productColumnSearch.trim().toLocaleLowerCase()))
    .sort((left, right) => quickSetupTemplate === "products"
      ? PRODUCT_TEMPLATE_SELECTABLE_COLUMNS.indexOf(left.name as typeof PRODUCT_TEMPLATE_SELECTABLE_COLUMNS[number]) - PRODUCT_TEMPLATE_SELECTABLE_COLUMNS.indexOf(right.name as typeof PRODUCT_TEMPLATE_SELECTABLE_COLUMNS[number])
      : left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
  const sopOverviewTabs = sopQuickSetup ? productTabs.filter(tab => !tab.id.startsWith("main_") && !tab.id.startsWith("new_overview_")) : [];
  const sopNewOverviewTabs = sopQuickSetup ? productTabs.filter(tab => tab.id.startsWith("new_overview_")) : [];
  const sopMainTabs = sopQuickSetup ? productTabs.filter(tab => tab.id.startsWith("main_")) : [];
  const sopActiveChildTabs = sopActiveParent === "overview" ? sopOverviewTabs : sopActiveParent === "new_overview" ? sopNewOverviewTabs : sopMainTabs;
  const sopActiveTabId = sopActiveChildTabs.some(tab => tab.id === sopActiveChild) ? sopActiveChild : sopActiveChildTabs[0]?.id || "";
  const sopActiveTab = sopQuickSetup ? productTabs.find(tab => tab.id === sopActiveTabId) : undefined;
  const sopAvailableColumns = sopActiveTab ? Array.from(new Set([
    ...(quickSetupPreset?.default_tabs?.find(tab => tab.id === sopActiveTab.id)?.columns || []),
    ...sopActiveTab.columns,
  ]))
    .filter(column => column !== quickSetupSharedKey)
    .filter(column => !productColumnSearch.trim() || column.toLocaleLowerCase().includes(productColumnSearch.trim().toLocaleLowerCase())) : [];

  const loadAdsSheetTab = async () => {
    if (!productSheetUrl.trim() || !productSheetTab.trim() || adsSheetLoading) return;
    setAdsSheetLoading(true); setError("");
    try {
      const preview = await api.customPages.previewSheetColumns([{ sheet_url: productSheetUrl.trim(), tab_name: productSheetTab.trim(), label: productSheetTab.trim() }]);
      const headers = (preview.headers || []).map(header => header.trim()).filter(Boolean);
      if (!headers.some(header => header.toLocaleLowerCase() === "campaign")) throw new Error('The Sheet needs a "Campaign" column so rows can match Meta campaigns safely.');
      const assigned = new Set(productTabs.filter(tab => tab.id !== "sheet-data").flatMap(tab => tab.columns).map(name => name.toLocaleLowerCase()));
      const tabColumns = headers.filter(header => !["campaign", "campaign id"].includes(header.toLocaleLowerCase()) && !assigned.has(header.toLocaleLowerCase()));
      if (!tabColumns.length) throw new Error("This Sheet has no new columns to place in a separate tab.");
      const profileByName = new Map((preview.columns || []).map(profile => [profile.name.toLocaleLowerCase(), profile]));
      setDatabaseColumns(current => {
        const presetNames = new Set((quickSetupPreset?.columns || []).map(column => column.name.toLocaleLowerCase()));
        const previousSheetOnly = new Set(adsSheetColumns.map(name => name.toLocaleLowerCase()).filter(name => !presetNames.has(name)));
        const retained = current.filter(column => !previousSheetOnly.has(column.name.toLocaleLowerCase()));
        const existing = new Set(retained.map(column => column.name.toLocaleLowerCase()));
        const additions = tabColumns.filter(name => !existing.has(name.toLocaleLowerCase())).map(name => {
          const inferred = String(profileByName.get(name.toLocaleLowerCase())?.type || "text").toLocaleLowerCase();
          const type: DatabaseColumnType = ["integer", "number", "currency", "percentage"].includes(inferred) ? "number" : ["date", "datetime"].includes(inferred) ? "date" : ["url", "image", "video"].includes(inferred) ? "url" : inferred === "boolean" ? "boolean" : "text";
          return { ...newDatabaseColumn(), name, type };
        });
        return [...retained, ...additions];
      });
      setProductTabs(current => [...current.filter(tab => tab.id !== "sheet-data"), { id: "sheet-data", label: productSheetTab.trim(), columns: tabColumns }]);
      setPinnedColumnsByTab(current => ({
        all: Array.from(new Set([...(current.all ?? Object.values(current).flat()), ...tabColumns.slice(0, 2)])),
      }));
      setAdsSheetColumns(headers);
    } catch (requestError: any) {
      setAdsSheetColumns([]);
      setError(requestError?.message || "Could not load the Google Sheet columns.");
    } finally { setAdsSheetLoading(false); }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitInFlight.current) return;
    if (!reachOutUsersReady || reachOutUsersLoading || reachOutUsersError) return setError("Page access is not verified yet. Wait for the user list to load or reopen this form to retry.");
    if (unavailableReachOutUserIds.length) return setError("Some selected users are unavailable or inactive. Review the page access selection before saving.");
    if (selectedDataSourceId === "inventory" && Object.values(inventorySetup.inventory_dashboard?.tab_labels || {}).some(label=>!label.trim())) return setError("Enter a name for each Inventory tab.");
    if (!title.trim()) return setError("Please provide a title for the section.");
    if (!selectedDataSourceId) return setError("Choose a data source for this page.");
    if (isOrderSource && !initialPage) {
      if (!extractGoogleSpreadsheetId(orderSheetUrl.trim())) return setError("Enter a valid Google Sheets workbook URL.");
      submitInFlight.current = true;
      setLoading(true); setError("");
      try {
        // Keep this modal responsive while the server validates and loads the
        // workbook. No page exists until a non-empty snapshot is ready.
        const creation = await orderManagementApi.create(title.trim(), orderSheetUrl.trim(), selectedDataSourceId === "dispatch" ? "dispatch" : "order", {
          tools_config: tools,
          workspace_config: {
            use_master_template: templateType === "custom",
            reach_out_user_ids: selectedReachOutUserIds,
            dashboard: { pinned_columns_by_tab: { all: (pinnedColumnsByTab.all || []).filter(column => orderColumns.includes(column)).slice(0, 2) } },
          },
        });
        let createdPageId = creation.status === "ready" ? creation.id : "";
        let consecutivePollFailures = 0;
        while (!createdPageId && creation.status === "creating") {
          await new Promise(resolve => window.setTimeout(resolve, 750));
          let job: Awaited<ReturnType<typeof orderManagementApi.creationStatus>>;
          try {
            job = await orderManagementApi.creationStatus(creation.job_id);
            consecutivePollFailures = 0;
          } catch (pollError) {
            consecutivePollFailures += 1;
            if (consecutivePollFailures >= 5) throw pollError;
            continue;
          }
          if (job.status === "failed") throw new Error(job.error || "The Order workbook could not be connected.");
          if (job.status === "ready") createdPageId = job.page_id;
        }
        if (!createdPageId) throw new Error("The Order page was not created.");
        if (selectedDataSourceId === "dispatch") {
          await api.customPages.initializeTagCatalog(createdPageId);
        }
        onSuccess(createdPageId);
        onClose();
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "The Order workbook could not be connected.");
      } finally {
        submitInFlight.current = false;
        setLoading(false);
      }
      return;
    }
    if (collectionQuickSetup && !selectedProviders.includes("shopify.collections")) return setError("Shopify Collections is required as the Collection data source.");
    if (collectionQuickSetup && !selectedCollectionColumns.length) return setError("Choose at least one Collection column.");
    if (collectionQuickSetup && selectedProviders.includes("google_sheets.semrush_collections") && !collectionSemrushSheetUrl.trim()) return setError("Enter the Semrush Google Sheet URL.");
    if (productsQuickSetup && !selectedProviders.length && !productSheetEnabled) return setError("Choose at least one Products data connection.");
    if (productsQuickSetup && productSheetEnabled && (!productSheetUrl.trim() || !productSheetTab.trim())) return setError("Enter the Google Sheet URL and tab name.");
    if (adsQuickSetup && productSheetEnabled && (!productSheetUrl.trim() || !productSheetTab.trim())) return setError("Enter the Google Sheet URL and tab name.");
    if (adsQuickSetup && productSheetEnabled && !adsSheetColumns.length) return setError("Load the Google Sheet columns before creating the Ads template.");
    if (klaviyoQuickSetup && !selectedProviders.includes("klaviyo.messages")) return setError("Klaviyo Messages is required as the Klaviyo data source.");
    if (templateType === "klaviyo" && chartsEnabled && chartSpecs.some(spec => !spec.x.trim() || !spec.y[0]?.trim())) return setError("Each chart needs an X-axis column and at least one value column.");
    if (quickSetupTemplate === "klaviyo" && !klaviyoSheets.length) return setError("Add at least one Klaviyo Google Sheet.");
    if (quickSetupTemplate === "klaviyo" && klaviyoSheets.some(source => !source.sheetUrl.trim() || !source.tabName.trim())) return setError("Complete or remove every Klaviyo Sheet entry.");
    if (sourceType === "sheet" && sources.some(source => source.fetching)) return setError("Google Sheet tabs are still loading. Please wait a moment and try again.");
    if (auditTemplateQuickSetup && (!sources[0]?.sheetUrl.trim() || !hasVisibleSheetTab(sources[0]))) return setError("Enter a Google Sheet URL and choose at least one sheet tab.");
    if (quickSetupUsesManagedTabs && !productTabs.length) return setError(`The ${managedOverviewLabel} tab is required.`);
    if (sopQuickSetup && !sopSelectedTabIds.length) return setError("Choose at least one SOP tab to show.");
    if (quickSetupUsesManagedTabs && !sopQuickSetup && (productTabs[0].id !== "overview" || productTabs[0].label !== managedOverviewLabel)) return setError(`The first managed tab must be ${managedOverviewLabel}.`);
    if (quickSetupUsesManagedTabs && !sopQuickSetup && productTabs.some((tab, index) => !tab.label.trim() || (index > 0 && !tab.columns.length))) return setError("Every additional tab needs a name and at least one column.");
    if (quickSetupUsesManagedTabs && !allowManagedColumnReuse) {
      const assigned = productTabs.flatMap(tab => tab.columns);
      if (new Set(assigned).size !== assigned.length) return setError("A column can belong to only one tab.");
    }
    if (configuringNewSource && shippingTemplate) {
      if (shippingDependenciesLoading) return setError("Shipping dependencies are still being checked. Please wait a moment.");
      if (shippingDependenciesError) return setError(shippingDependenciesError);
    }
    if (sourceType === "sheet" && (!sources.length || sources.some(source => !source.sheetUrl.trim() || !hasVisibleSheetTab(source)))) return setError("Add at least one Google Sheet source and choose a visible tab.");
    const cleanedColumns = databaseColumns
      .map(({ key: _key, persisted: _persisted, ...column }) => ({ ...column, name: column.name.trim() }));
    if (sourceType === "database" && !managedSource && !cleanedColumns.length) return setError("Add at least one database column or choose a template quick setup.");
    if (sourceType === "database" && !managedSource && cleanedColumns.some(column => !column.name)) return setError("Each database column needs a name.");
    if (sourceType === "database" && !managedSource) {
      const counts = cleanedColumns.reduce<Record<string, { label: string; count: number }>>((result, column) => {
        const key = column.name.toLocaleLowerCase();
        result[key] = { label: result[key]?.label || column.name, count: (result[key]?.count || 0) + 1 };
        return result;
      }, {});
      const duplicates = Object.values(counts).filter(item => item.count > 1).map(item => item.label);
      if (duplicates.length) return setError(`Duplicate database column ${duplicates.length === 1 ? "name" : "names"}: ${duplicates.join(", ")}. Each column name must be unique.`);
    }
    if (sourceType === "database" && !managedSource && cleanedColumns.some(column => column.name === "_row_id")) return setError("_row_id is a reserved column name.");
    if (configuringNewSource && sourceType === "database" && !managedSource && initialDatabaseInput === "api" && !initialApiUrl.trim()) return setError("Enter the REST API URL.");
    const sourceChanged = Boolean(initialPage && (dataSourceChanged || initialPage.source_type !== sourceType));
    if (sourceChanged && !sourceChangeConfirmed.current) {
      setSourceChangeConfirmOpen(true);
      return;
    }
    sourceChangeConfirmed.current = false;
    submitInFlight.current = true;
    setLoading(true); setError("");
    let createdPageIdToCleanup = "";
    const creationSyncDeadline = Date.now() + CREATION_SYNC_BUDGET_MS;
    try {
      let backgroundSyncConnections: Array<{ id: string; config?: Record<string, any> }> = [];
      // Retain every discovered worksheet so unselected tabs remain available
      // in Customize. Only templates with a fixed worksheet discard extras.
      const selectedTabsOnly = Boolean(getCustomPageTemplate(selectedDataSourceId)?.capabilities.fixedSheetTab);
      const sourcePayload = expandSheetSources(sources, selectedTabsOnly);
      const visibleSourceIds = new Set(expandSheetSources(sources, true).map(source => source.id));
      const initiallyHiddenTabs = sourcePayload.filter(source => !visibleSourceIds.has(source.id)).map(source => source.id).filter(Boolean) as string[];
      const payload = {
        title: title.trim(),
        template_type: templateType,
        data_source_id: selectedDataSourceId,
        source_type: sourceType,
        sheet_url: sourceType === "sheet" ? sourcePayload[0].sheet_url : undefined,
        tab_name: sourceType === "sheet" ? sourcePayload[0].tab_name : undefined,
        sources: sourceType === "sheet" ? sourcePayload : [],
        database_config: sourceType === "database" && !managedSource ? {
          columns: cleanedColumns,
          default_filters: Object.fromEntries(Object.entries(defaultFilters).filter(([name, value]) => cleanedColumns.some(column => column.name === name && column.filterable) && value.trim())),
        } : undefined,
        filter_config: sourceType === "sheet" ? {
          columns: auditTemplateQuickSetup ? ["Main Category", "Subcategory", "Priority"] : sheetFilterColumns,
          default_filters: Object.fromEntries(Object.entries(defaultFilters).filter(([name, value]) => sheetFilterColumns.includes(name) && value.trim())),
        } : undefined,
        confirm_source_change: sourceChanged,
        reach_out_user_ids: selectedReachOutUserIds,
        tools_config: tools,
      };
      const created = initialPage ? await api.customPages.update(initialPage.id, payload) : await api.customPages.create(payload);
      if (!initialPage) createdPageIdToCleanup = created.id;
      if (configuringNewSource && !managedSource && (sourceType === "sheet" || !quickSetup)) {
        try {
          const creationPinnedColumns = (pinnedColumnsByTab.all || []).filter(column => sourceType === "sheet"
            ? sheetColumns.includes(column)
            : cleanedColumns.some(item => item.name === column)).slice(0, 2);
          await api.customPages.saveWorkspace(created.id, {
            tabs_by_source: {},
            color_rules_by_source: {},
            dashboard: {
              hidden_tabs: initiallyHiddenTabs,
              pinned_columns_by_tab: sourceType === "sheet"
                ? Object.fromEntries(sourcePayload.map(source => [source.id || "all", creationPinnedColumns]))
                : { all: oosTemplate ? [...OOS_PINNED_COLUMNS] : creationPinnedColumns },
              ...(oosTemplate ? { filter_columns: ["Vendor"] } : {}),
            },
          });
        } catch (workspaceError) {
          throw workspaceError;
        }
      }
      if (!initialPage && shippingTemplate) {
        await api.customPageShipping.prepare(created.id);
      }
      if (sourceType === "database" && quickSetup) {
        const providers = connectionCatalog?.providers.filter(provider => selectedProviders.includes(provider.id)) || [];
        if (!providers.length && !(productsQuickSetup && productSheetEnabled)) throw new Error("Choose at least one predefined data connection.");
        try {
          const productTabConfig = quickSetupUsesManagedTabs ? productTabs.map((tab, index) => sopQuickSetup
            ? { ...tab, label: tab.label.trim() }
            : { ...tab, id: index === 0 ? "overview" : tab.id, label: index === 0 ? managedOverviewLabel : tab.label.trim() }) : [];
          await api.customPages.saveWorkspace(created.id, {
            tabs_by_source: {}, color_rules_by_source: {},
            ...(sopQuickSetup ? { sop_hierarchy_version: 2 } : {}),
            ...(quickSetupUsesManagedTabs ? { product_tabs: productTabConfig } : {}),
            dashboard: { visible_columns_by_tab: quickSetupUsesManagedTabs
              ? Object.fromEntries(productTabConfig.map(tab => [tab.id, [...(quickSetupSharedKey ? [quickSetupSharedKey] : []), ...tab.columns]]))
              : { all: orderCollectionColumns(selectedCollectionColumns) },
              ...(sopQuickSetup ? { hidden_tabs: productTabConfig.filter(tab => !sopSelectedTabIds.includes(tab.id)).map(tab => tab.id) } : {}),
              pinned_columns_by_tab: quickSetupUsesManagedTabs
                ? Object.fromEntries(productTabConfig.map(tab => [tab.id, (pinnedColumnsByTab.all ?? Array.from(new Set(Object.values(pinnedColumnsByTab).flat())))
                  .filter(column => column === quickSetupSharedKey || tab.columns.includes(column)).slice(0, 2)]))
                : { all: (pinnedColumnsByTab.all || quickSetupDefinition?.capabilities.stickyColumns || []).filter(column => selectedCollectionColumns.includes(column)).slice(0, 2) },
              ...(quickSetupDefinition?.capabilities.defaultFilterColumns.length ? { filter_columns: [...quickSetupDefinition.capabilities.defaultFilterColumns] } : {}),
            },
          });
          const connections: any[] = [];
          const stores = productsQuickSetup ? [presetStores[0] || "tdo"] : [""];
          for (const provider of providers) {
            for (const store of stores) {
            const payload = {
              name: `${provider.group === "google_sheets" ? "Google Sheets" : provider.group.toUpperCase()} · ${provider.label}`,
              kind: "api", enabled: true, schedule_minutes: presetSchedule, sync_mode: "upsert",
              unique_key: provider.unique_key, secret: "", config: { provider_id: provider.id, ...(store ? { store } : {}), ...(collectionQuickSetup && provider.id === "google_sheets.semrush_collections" && collectionSemrushSheetUrl.trim() ? { sheet_url: collectionSemrushSheetUrl.trim() } : {}) },
            };
            const existing = !dataSourceChanged ? existingConnections.find(connection => String(connection.config?.provider_id || "") === provider.id && (collectionQuickSetup || String(connection.config?.store || "") === store)) : undefined;
            connections.push(existing ? await api.customPages.updateConnection(created.id, existing.id, payload) : await api.customPages.createConnection(created.id, payload));
            }
          }
          if (productsQuickSetup && productSheetEnabled) {
            connections.push(await api.customPages.createConnection(created.id, {
              name: `Google Sheets · ${productSheetTab.trim()}`,
              kind: "sheet", enabled: true, schedule_minutes: presetSchedule, sync_mode: "upsert",
              unique_key: PRODUCT_TEMPLATE_SHARED_COLUMN, secret: "",
              config: { sheet_url: productSheetUrl.trim(), tab_name: productSheetTab.trim(), mapping: {} },
            }));
          }
          if (adsQuickSetup && productSheetEnabled) {
            connections.push(await api.customPages.createConnection(created.id, {
              name: `Google Sheets · ${productSheetTab.trim()}`,
              kind: "sheet", enabled: true, schedule_minutes: presetSchedule, sync_mode: "upsert",
              unique_key: "Campaign", secret: "",
              config: { sheet_url: productSheetUrl.trim(), tab_name: productSheetTab.trim(), mapping: {} },
            }));
          }
          if (quickSetupTemplate === "klaviyo") {
            for (const source of klaviyoSheets) {
              connections.push(await api.customPages.createConnection(created.id, {
                name: `Google Sheets · ${source.label}`,
                kind: "sheet", enabled: true, schedule_minutes: presetSchedule, sync_mode: "upsert",
                unique_key: "Message ID", secret: "",
                config: {
                  sheet_url: source.sheetUrl.trim(), tab_name: source.tabName.trim(),
                  label: source.label, mapping: {}, purpose: "klaviyo_sheet",
                },
              }));
            }
          }
          const connectionRank = (connection: any) => {
            const providerId = String(connection.config?.provider_id || "");
            if (adsQuickSetup) return ({ "meta_ads.campaigns": 0, "meta_ads.creatives": 1, "ads.conversions": 2, "ads.orders": 3 } as Record<string, number>)[providerId] ?? 4;
            return providerId.startsWith("shopify.") ? 0 : connection.kind === "sheet" ? 2 : 1;
          };
          const ordered = [...connections].sort((left, right) => connectionRank(left) - connectionRank(right));
          backgroundSyncConnections = ordered;
        } catch (connectionError) {
          throw connectionError;
        }
      } else if (configuringNewSource && sourceType === "database" && initialDatabaseInput !== "manual") {
        try {
          const connection = await api.customPages.createConnection(created.id, {
            name: "REST API",
            kind: initialDatabaseInput,
            enabled: true,
            schedule_minutes: initialApiSchedule,
            sync_mode: "append",
            unique_key: null,
            secret: initialApiSecret,
            config: {
              url: initialApiUrl.trim(), records_path: initialApiRecordsPath.trim(), auth_type: initialApiAuth,
              requests_per_minute: 60, pagination_mode: "none", mapping: {},
            },
          });
          await api.customPages.syncConnection(created.id, connection.id);
        } catch (connectionError) {
          throw connectionError;
        }
      }
      if (collectionQuickSetup) {
        const shopifyConnection = backgroundSyncConnections.find(connection => connection.config?.provider_id === "shopify.collections");
        if (shopifyConnection) {
          // Seed the new page from the persisted Shopify cache. This is fast
          // and guarantees the table has rows before the modal closes.
          await withinCreationSyncBudget(api.customPages.syncConnection(created.id, shopifyConnection.id, true), creationSyncDeadline);
          let initialData = await api.customPages.getData(created.id, { page: 1, limit: 1 });
          if (!initialData.total_rows) {
            // A new installation has no cache yet. Fetch the first successful
            // store, show its rows, and leave the remaining stores to background sync.
            await withinCreationSyncBudget(api.customPages.syncConnection(created.id, shopifyConnection.id, false, true), creationSyncDeadline);
            initialData = await api.customPages.getData(created.id, { page: 1, limit: 1 });
          }
          if (!initialData.total_rows) throw new Error("No Shopify collection data is available yet. Check the Shopify connections and try again.");
        }
      }
      if (productsQuickSetup && backgroundSyncConnections.length) {
        // Open as soon as the first committed batch exists. Remaining batches
        // and providers continue in order and refresh the table progressively.
        await withinCreationSyncBudget(prepareFirstProductBatch(created.id, backgroundSyncConnections), creationSyncDeadline);
      }
      if (adsQuickSetup && backgroundSyncConnections.length) {
        // A usable Ads table needs both campaign metrics and creative-owned
        // fields. Wait for those two connected sources before opening; the
        // independent conversion/order tabs may continue in the background.
        const campaignConnection = backgroundSyncConnections.find(connection => connection.config?.provider_id === "meta_ads.campaigns");
        if (campaignConnection) {
          await withinCreationSyncBudget(api.customPages.syncConnection(created.id, campaignConnection.id), creationSyncDeadline);
          const initialData = await api.customPages.getData(created.id, { page: 1, limit: 1, filters: { "_Ads Record Type": "ads" } });
          if (!initialData.total_rows) throw new Error("No Meta campaign data is available yet. Check the Meta Ads connection and try again.");
          backgroundSyncConnections = backgroundSyncConnections.filter(connection => connection.id !== campaignConnection.id);
        }
        const creativeConnection = backgroundSyncConnections.find(connection => connection.config?.provider_id === "meta_ads.creatives");
        if (creativeConnection) {
          await withinCreationSyncBudget(syncProviderConnectionAndWait(created.id, creativeConnection), creationSyncDeadline);
          backgroundSyncConnections = backgroundSyncConnections.filter(connection => connection.id !== creativeConnection.id);
        }
      }
      if (quickSetupTemplate === "klaviyo" && backgroundSyncConnections.length) {
        // The Klaviyo provider reads the local cache and is fast enough to seed
        // synchronously, so the new page opens with complete message rows.
        await withinCreationSyncBudget(api.customPages.syncConnection(created.id, backgroundSyncConnections[0].id), creationSyncDeadline);
        backgroundSyncConnections = backgroundSyncConnections.slice(1);
      }
      if (quickSetupTemplate === "sop" && backgroundSyncConnections.length) {
        // The SOP provider adapts the existing cached Sheet reader and daily
        // state store. Seed it before opening so the new page never starts as
        // an empty table while the background queue is still running.
        await withinCreationSyncBudget(api.customPages.syncConnection(created.id, backgroundSyncConnections[0].id), creationSyncDeadline);
        backgroundSyncConnections = backgroundSyncConnections.slice(1);
      }
      try {
        const currentWorkspace = await api.customPages.getWorkspace(created.id);
        const { charts: _savedCharts, ...workspaceWithoutCharts } = currentWorkspace.config || {};
        await api.customPages.saveWorkspace(created.id, {
          ...workspaceWithoutCharts,
          reach_out_user_ids: selectedReachOutUserIds,
          ...(selectedDataSourceId === "inventory" ? {
            inventory_tables: Object.fromEntries([...Object.entries(inventorySetup.inventory_tables || {}), ...Object.keys(inventoryColumns).filter(key=>!inventorySetup.inventory_tables?.[key]).map(key=>[key,{} as InventoryTableConfig] as const)].map(([key,config])=>[key,{...config,tools:{show_sync:true,show_export:true,...config.tools,...tools}}])),
            inventory_dashboard: inventorySetup.inventory_dashboard || {},
            inventory_extra_tabs: inventorySetup.inventory_extra_tabs || [],
          } : {}),
          ...(["custom", "klaviyo"].includes(String(templateType)) && chartsEnabled ? { charts: chartSpecs.map(spec => ({ title: spec.title.trim() || "Chart", x: spec.x.trim(), y: spec.y.map(name => name.trim()).filter(Boolean) })) } : {}),
          kpi_cards: {
            enabled: kpiCardsEnabled,
            columns: kpiCardsEnabled ? selectedKpiColumns.filter(c => numericKpiColumnOptions.includes(c)) : [],
          },
        });
      } catch (workspaceError) {
        throw workspaceError;
      }
      if (!initialPage && !isOrderSource && quickSetupTemplate !== "klaviyo") {
        // Materialise the page-owned "<Panel> Tags" worksheet as part of
        // creation so Google Sheets is the catalog source from the start.
        await api.customPages.initializeTagCatalog(created.id, sourceType === "sheet" ? sourcePayload[0]?.id : undefined);
      }
      // Enrichment continues after the primary rows exist. Progress events make
      // the open page fetch each newly committed provider batch.
      if (backgroundSyncConnections.length) {
        // Products providers all merge into the same style rows. Shopify must
        // finish inserting the complete catalogue before GA4/GMC/database
        // enrichments update it; serial runs also avoid SQLite write contention.
        // Submit all Products jobs before closing the builder. The server
        // continues enrichment even if this browser tab is refreshed/closed.
        const queuedRuns = productsQuickSetup
          ? Object.fromEntries((await api.customPages.startProductSync(created.id)).runs.map(run => [run.connection_id, run.id]))
          : {};
        void syncProviderConnectionsInBackground(created.id, backgroundSyncConnections, productsQuickSetup, queuedRuns);
      }
      const initialManagedTab = sopQuickSetup
        ? productTabs.find(tab => sopSelectedTabIds.includes(tab.id))?.id
        : quickSetupUsesManagedTabs ? "overview" : "all";
      try { sessionStorage.setItem(`custom-page:${created.id}:active-tab`, initialManagedTab || "all"); } catch { /* Browser storage is optional. */ }
      createdPageIdToCleanup = "";
      onSuccess(created.id); onClose();
    } catch (requestError: any) {
      if (createdPageIdToCleanup && shippingTemplate) {
        try { await api.customPages.delete(createdPageIdToCleanup); } catch { /* A failed provisional page remains recoverable from the sidebar. */ }
        createdPageIdToCleanup = "";
        setError(requestError?.message || "Shipping data could not be prepared. Check ShipStation and try again.");
        return;
      }
      if (createdPageIdToCleanup) {
        try { sessionStorage.setItem(`custom-page:${createdPageIdToCleanup}:creation-warning`, requestError?.message || "Some data connections need to be retried."); } catch { /* Browser storage is optional. */ }
        void api.customPages.listConnections(createdPageIdToCleanup)
          .then(connections => syncProviderConnectionsInBackground(createdPageIdToCleanup, connections))
          .catch(() => undefined);
        onSuccess(createdPageIdToCleanup);
        onClose();
        return;
      }
      setError(requestError?.message || "Failed to create custom page.");
    } finally { submitInFlight.current = false; setLoading(false); }
  };

  const loadSheetColumns = async () => {
    if (sources.some(source => source.fetching)) return setError("Google Sheet tabs are still loading. Please wait a moment and try again.");
    if (!sources.length || sources.some(source => !source.sheetUrl.trim() || !hasVisibleSheetTab(source))) return setError("Complete each Google Sheet source before loading columns.");
    const sourcePayload = expandSheetSources(sources, true);
    setLoadingColumns(true); setError("");
    try {
      const result = await api.customPages.previewSheetColumns(sourcePayload);
      setSheetColumns(result.headers || []);
      setSheetColumnProfiles(result.columns || []);
      setSheetFilterColumns(current => current.filter(column => result.headers.includes(column)));
      setFilterConfigTouched(true);
    } catch (requestError: any) {
      setError(requestError?.message || "Failed to load Google Sheet columns.");
    } finally { setLoadingColumns(false); }
  };

  const toolChoices = [
    ["search", "Search Bar", Search], ["filter", "Filter Toolbar", SlidersHorizontal],
    ["columns", "Column Manager", Layers], ["sorting", "Column Sorting", ArrowUpDown],
    ["table", "Data Table", TableProperties], ["pagination", "Auto Pagination (> 50 rows)", TableProperties],
  ] as const;

  const cancelSourceChange = () => {
    sourceChangeConfirmed.current = false;
    setSourceChangeConfirmOpen(false);
  };

  const confirmSourceChange = () => {
    sourceChangeConfirmed.current = true;
    setSourceChangeConfirmOpen(false);
    window.requestAnimationFrame(() => formRef.current?.requestSubmit());
  };

  return <><div onMouseDown={event => { if (event.target === event.currentTarget && !loading) onClose(); }} className="fixed inset-y-0 z-[10040] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm sm:p-5" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}>
    <ResizableModalFrame defaultWidth={1180} defaultHeight={860} minWidth={680} className="w-full rounded-2xl border border-dark-border bg-dark-bg2 shadow-[0_28px_80px_-24px_rgba(15,23,42,0.55)]">
      <PopupHeader crumbs="Templates" kind={<span className="tm-pillbtn"><FileText size={13} />Custom page</span>}
        title={<h2 className="tm-ttl">{initialPage ? "Edit Custom Page" : "Create Custom Page"}</h2>}
        subtitle="Choose a data source and template for your custom page."
        review={{ kind: "custom_page_builder", label: "Custom page builder" }}
        navigation={onBack && <button type="button" onClick={onBack} disabled={loading} className="tm-ibtn" aria-label="Back to Customize" title="Back to Customize"><ArrowLeft size={18} /></button>}
        actions={<button type="button" onClick={onClose} disabled={loading} className="tm-ibtn" aria-label="Close"><X size={18} /></button>} />
      <form ref={formRef} onSubmit={handleSubmit} aria-busy={loading} className="relative flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 bg-dark-bg/70">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5 lg:p-6">
          {error && <div className="rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-400">{error}</div>}
          <div id="builder-page-details" data-builder-step="1" className="scroll-mt-4 rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"><div className="mb-3 flex items-start gap-3"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-indigo-50 dark:bg-indigo-500/10 text-[11px] font-bold text-indigo-600 dark:text-indigo-400">1</span><div><h3 className="text-xs font-bold text-dark-text">Page title</h3><p className="mt-0.5 text-[10px] text-dark-text3">Give your custom page a clear and meaningful title.</p></div></div><label className="relative block"><FileText size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-indigo-400" /><input value={title} onChange={event => setTitle(event.target.value)} placeholder="e.g. Marketing Tracker" className="input-field h-10 w-full pl-9" aria-label="Page title" /></label></div>

          <CustomPageSourceTemplatePicker
            dataSources={dataSourceOptions}
            templates={availableTemplateDefinitions}
            selectedSourceId={selectedDataSourceId}
            selectedTemplateId={templateType}
            loading={connectionCatalogLoading || loading}
            sourceDetails={isOrderSource ? <div className="mt-4 border-t border-dark-border pt-4">
              <label className="block text-xs font-semibold text-dark-text2">Google Sheets workbook URL
                <input type="url" required disabled={loading || orderPreviewLoading} value={orderSheetUrl} onChange={event => { setOrderSheetUrl(event.target.value); setOrderColumns([]); setPinnedColumnsByTab({ all: [] }); setError(""); }} placeholder="https://docs.google.com/spreadsheets/d/.../edit" className="mt-2 h-10 w-full rounded-xl border border-dark-border bg-dark-bg2 px-3 text-xs font-normal text-dark-text placeholder-dark-text3 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-60" />
              </label>
              <p className="mt-2 text-xs text-dark-text3">The {dispatchSource ? "Dispatch Board" : "Order"} template reads Pickups, Pick List, RF Hold Orders and RISKEY. Pre-Order Data and every other worksheet are ignored.</p>
            </div> : undefined}
            onSelectSource={selectDataSource}
            onSelectTemplate={setTemplateType}
          />

          <section id="builder-reach-users" data-builder-step="3" className="scroll-mt-4 rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="flex items-center gap-2 text-xs font-bold text-dark-text"><span className="grid h-7 w-7 place-items-center rounded-full bg-indigo-50 dark:bg-indigo-500/10 text-[11px] font-bold text-indigo-600 dark:text-indigo-400">3</span>Reach out users</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Choose who can access this page. Leave empty to make it available to everyone.</p></div><button type="button" disabled={reachOutUsersLoading || !reachOutUsers.length} onClick={() => setSelectedReachOutUserIds(current => current.length === reachOutUsers.length ? [] : reachOutUsers.map(user => user.id))} className="rounded-full bg-indigo-50 dark:bg-indigo-500/10 px-2.5 py-1 text-[10px] font-bold text-indigo-600 dark:text-indigo-400 transition-colors hover:bg-indigo-100 dark:hover:bg-indigo-500/20 disabled:opacity-50">{selectedReachOutUserIds.length === reachOutUsers.length && reachOutUsers.length ? "Clear all" : "Select all"}</button></div>
            {reachOutUsersError ? <div className="mt-3 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-400">{reachOutUsersError}</div> : <><label className="relative mt-3 block"><Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input value={reachOutUserSearch} onChange={event => setReachOutUserSearch(event.target.value)} placeholder="Search users by name or email" className="input-field h-9 w-full pl-8 text-xs" /></label><div className="mt-2 grid max-h-44 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">{reachOutUsersLoading ? Array.from({ length: 4 }).map((_, index) => <div key={index} className="h-10 animate-pulse rounded-lg bg-dark-bg3" />) : reachOutUsers.filter(user => !reachOutUserSearch.trim() || `${user.name} ${user.email}`.toLocaleLowerCase().includes(reachOutUserSearch.trim().toLocaleLowerCase())).map(user => { const selected = selectedReachOutUserIds.includes(user.id); return <label key={user.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 transition-colors ${selected ? "border-indigo-500/40 bg-indigo-500/10" : "border-dark-border bg-dark-bg2 hover:border-indigo-500/25"}`}><input type="checkbox" checked={selected} onChange={event => setSelectedReachOutUserIds(current => event.target.checked ? [...current, user.id] : current.filter(id => id !== user.id))} className="h-3.5 w-3.5 accent-indigo-500" /><span className="min-w-0"><span className="block truncate text-[11px] font-semibold text-dark-text">{user.name}</span><span className="block truncate text-[9px] text-dark-text3">{user.email}</span></span></label>; })}{!reachOutUsersLoading && !reachOutUsers.length && <div className="col-span-full rounded-lg border border-dashed border-dark-border px-3 py-6 text-center text-[10px] text-dark-text3">No active account users are available.</div>}</div></>}
            {reachOutUsersReady && unavailableReachOutUserIds.length > 0 && <div role="alert" className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">{unavailableReachOutUserIds.length} previously selected users are unavailable or inactive. Select the intended active users before removing unavailable selections.<button type="button" disabled={!selectedReachOutUserIds.some(id => activeReachOutUserIds.has(id))} onClick={() => setSelectedReachOutUserIds(current => current.filter(id => activeReachOutUserIds.has(id)))} className="ml-2 font-semibold underline disabled:opacity-50">Remove unavailable selections</button></div>}
          </section>

          <div id="builder-data-source" data-builder-step="4" className="scroll-mt-4 space-y-4">
          {isOrderSource && <section className="rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50/45 dark:bg-indigo-500/10 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Order workbook check</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Detect the live columns, Pick List sections and RF header before creating the page.</p></div>
              <button type="button" disabled={orderPreviewLoading || loading || !orderSheetUrl.trim()} className="btn-secondary" onClick={async () => {
                setOrderPreviewLoading(true); setError("");
                try {
                  const preview = await orderManagementApi.preview(orderSheetUrl.trim());
                  const hiddenOrderColumns = new Set(["work status", "assignee", "work notes", "needs review"]);
                  setOrderColumns(Array.from(new Set([
                    "Order #", "SKU",
                    ...preview.queues.flatMap(queue => queue.fields).filter(column => !hiddenOrderColumns.has(column.trim().toLocaleLowerCase())),
                    "Group", "Source Date", "Source Status",
                  ])));
                } catch (reason) { setOrderColumns([]); setError(reason instanceof Error ? reason.message : "Could not load the Order workbook."); }
                finally { setOrderPreviewLoading(false); }
              }}><RefreshCw size={12} className={orderPreviewLoading ? "animate-spin" : ""} />{orderPreviewLoading ? "Checking workbook..." : orderColumns.length ? "Check again" : "Check workbook"}</button>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{ORDER_QUEUES.map(queue => <div key={queue} className="rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2"><span className="block text-[10px] font-bold text-dark-text2">{queue}</span><span className="mt-0.5 block text-[9px] text-dark-text3">{queue === "Pick List" ? "Warehouse · Sale Items / Numeros · Wholesale" : queue === "RF Hold Orders" || queue === "RISKEY" ? "Own sheet view + Combined by order number" : "All non-empty rows"}</span></div>)}</div>
            {orderColumns.length > 0 && <p className="mt-3 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">Workbook ready · {orderColumns.length} available columns detected</p>}
          </section>}

          {selectedDataSourceId === "collection" && <section className={`rounded-xl border p-4 ${collectionQuickSetup ? "border-indigo-500/40 bg-indigo-500/10" : "border-dark-border bg-dark-bg/35"}`}>
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Collection dashboard quick setup</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Use Shopify collections from every connected store, then enrich matching URLs with GA4 and Semrush data.</p></div>{collectionQuickSetup ? <button type="button" onClick={() => { setCollectionQuickSetup(false); setQuickSetupTemplate(null); }} className="btn-secondary">Use custom setup</button> : <button type="button" disabled={connectionCatalogLoading || loading} onClick={() => { setCollectionQuickSetup(true); void enableTemplateQuickSetup("collection"); }} className="btn-primary disabled:cursor-wait disabled:opacity-60"><Link2 size={12} />{connectionCatalogLoading ? "Loading setup..." : "Use quick setup"}</button>}</div>
            {collectionQuickSetup && <div className="mt-4 space-y-4 border-t border-indigo-500/20 pt-4">
              <label className="block max-w-xs"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Automatic sync</span><select value={presetSchedule} onChange={event => setPresetSchedule(Number(event.target.value))} className="input-field h-10 w-full"><option value={0}>Manual only</option><option value={15}>Every 15 minutes</option><option value={60}>Every hour</option><option value={360}>Every 6 hours</option><option value={1440}>Every day</option></select></label>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-3">{connectionCatalog?.providers.filter(provider => collectionPreset?.providers.includes(provider.id)).map(provider => { const checked = selectedProviders.includes(provider.id); const required = provider.id === "shopify.collections"; const sourceLabel = provider.group === "shopify" ? "REST API · Shopify" : provider.group === "ga4" ? "GA4" : "Google Sheets"; return <label key={provider.id} className={`rounded-lg border p-3 ${required ? "cursor-default" : "cursor-pointer"} ${checked ? "border-indigo-500/50 bg-indigo-500/10" : "border-dark-border bg-dark-bg2"}`}><span className="flex items-center gap-2"><input type="checkbox" checked={checked} disabled={required} onChange={event => setSelectedProviders(current => event.target.checked ? [...current, provider.id] : current.filter(id => id !== provider.id))} className="accent-indigo-500 disabled:opacity-70" /><span className="text-xs font-semibold text-dark-text">{sourceLabel}</span>{required && <span className="ml-auto rounded-full bg-indigo-500/15 px-2 py-0.5 text-[9px] font-bold text-indigo-300">Required</span>}</span><select disabled className="input-field mt-2 h-9 w-full opacity-80"><option>{provider.label}</option></select><span className="mt-2 block text-[10px] leading-4 text-dark-text3">{provider.description}</span></label>; })}</div>
              {selectedProviders.includes("google_sheets.semrush_collections") && <label className="block"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Semrush Google Sheet URL</span><input type="url" required value={collectionSemrushSheetUrl} onChange={event => setCollectionSemrushSheetUrl(event.target.value)} placeholder="https://docs.google.com/spreadsheets/d/.../edit?gid=..." className="input-field h-10 w-full" /><span className="mt-1 block text-[9px] text-dark-text3">Matching Shopify collection URLs receive Position, Traffic, and Timestamp data. Sheet-only URLs do not create collection rows.</span></label>}
              <p className="text-[10px] text-dark-text3">Shopify is the source of truth for collection rows. GA4 and Semrush update only matching cached collections.</p>
            </div>}
          </section>}

          {configuringNewSource && selectedDataSourceId === "klaviyo" && <section className={`rounded-xl border p-3.5 ${klaviyoQuickSetup ? "border-indigo-500/40 bg-indigo-500/10" : "border-dark-border bg-dark-bg/35"}`}>
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Klaviyo dashboard quick setup</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Reuse the existing Klaviyo API connection and attach one or more working Sheets used by the team.</p></div>{klaviyoQuickSetup ? <button type="button" onClick={() => setQuickSetupTemplate(null)} className="btn-secondary">Use custom setup</button> : <button type="button" disabled={connectionCatalogLoading || loading || !klaviyoPreset?.default_providers.length} onClick={() => void enableTemplateQuickSetup("klaviyo")} className="btn-primary disabled:cursor-wait disabled:opacity-60"><Link2 size={12} />{connectionCatalogLoading ? "Loading setup..." : "Use quick setup"}</button>}</div>
            {klaviyoQuickSetup && <div className="mt-3 space-y-3 border-t border-indigo-500/20 pt-3">
              <div className="grid grid-cols-1 items-end gap-3 lg:grid-cols-[180px_minmax(280px,1fr)]">
                <label><span className="mb-1 block text-[10px] font-semibold text-dark-text3">Automatic sync</span><select value={presetSchedule} onChange={event => setPresetSchedule(Number(event.target.value))} className="input-field h-9 w-full"><option value={0}>Manual only</option><option value={15}>Every 15 minutes</option><option value={60}>Every hour</option><option value={360}>Every 6 hours</option><option value={1440}>Every day</option></select></label>
                {connectionCatalog?.providers.filter(provider => klaviyoPreset?.providers.includes(provider.id)).map(provider => <div key={provider.id}><span className="mb-1 block text-[10px] font-semibold text-dark-text3">Primary source</span><div className="flex h-9 items-center gap-2 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3"><input type="checkbox" checked readOnly disabled className="accent-indigo-500 disabled:opacity-70" /><span className="min-w-0 flex-1 truncate text-xs font-semibold text-dark-text">Klaviyo API · {provider.label}</span><span className="rounded-md bg-indigo-500/15 px-2 py-0.5 text-[8px] font-bold text-indigo-300">Required</span></div></div>)}
              </div>
              <div className="flex items-center justify-between gap-3"><span className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">Working Sheets</span><button type="button" onClick={() => setKlaviyoSheets(current => [...current, { sheetUrl: "", tabName: `Sheet${current.length + 1}`, label: `Sheet ${current.length + 1}` }])} className="btn-secondary h-8 px-2.5 text-[10px]"><Plus size={12} />Add Sheet</button></div>
              <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">{klaviyoSheets.map((source, index) => <div key={source.label} className="grid grid-cols-[minmax(0,1fr)_110px_auto] items-end gap-2 rounded-lg border border-dark-border bg-dark-bg2 p-2.5"><label><span className="mb-1 block text-[10px] font-semibold text-dark-text3">{source.label} URL</span><input type="url" required value={source.sheetUrl} onChange={event => setKlaviyoSheets(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, sheetUrl: event.target.value } : item))} placeholder="https://docs.google.com/spreadsheets/d/..." className="input-field h-9 w-full" /></label><label><span className="mb-1 block text-[10px] font-semibold text-dark-text3">Tab</span><input required value={source.tabName} onChange={event => setKlaviyoSheets(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, tabName: event.target.value } : item))} className="input-field h-9 w-full" /></label><button type="button" disabled={klaviyoSheets.length === 1} onClick={() => setKlaviyoSheets(current => current.filter((_, itemIndex) => itemIndex !== index).map((item, nextIndex) => ({ ...item, label: `Sheet ${nextIndex + 1}` })))} title={klaviyoSheets.length === 1 ? "At least one Sheet is required" : `Remove ${source.label}`} aria-label={`Remove ${source.label}`} className="grid h-9 w-9 place-items-center rounded-lg border border-dark-border text-dark-text3 transition-colors hover:border-red-400/50 hover:bg-red-500/10 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-30"><Trash2 size={13} /></button></div>)}</div>
              <p className="text-[9px] leading-4 text-dark-text3">Overview stays connected to the Klaviyo backend/API. Every attached Sheet appears as a dashboard tab. Tags are saved against the matching message row in its attached Sheet; no separate tag Sheet URL is required.</p>
            </div>}
          </section>}

          {["custom", "klaviyo"].includes(String(templateType)) && <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Dashboard charts</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Charts are optional. Add them only when this page needs a visual summary.</p></div><button type="button" onClick={() => setChartsEnabled(current => !current)} className={chartsEnabled ? "btn-secondary" : "btn-primary"}>{chartsEnabled ? "Remove charts" : "Add charts"}</button></div>
            {chartsEnabled && <><datalist id="klaviyo-chart-columns">{chartColumnOptions.map(column => <option key={column} value={column} />)}</datalist>
            <div className="mt-3 border-t border-dark-border pt-3"><p className="mb-3 text-[10px] leading-4 text-dark-text3">Name each chart and choose its grouping and value columns. Date columns are grouped by day; totals are summed and percentages are averaged.</p><div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{chartSpecs.map((spec, index) => <div key={index} className="space-y-2 rounded-lg border border-dark-border bg-dark-bg2 p-3">
              <label className="block"><span className="mb-1 block text-[10px] font-semibold text-dark-text3">Chart {index + 1} name</span><input value={spec.title} maxLength={80} onChange={event => updateChartSpec(index, { title: event.target.value })} placeholder="e.g. Revenue by day" className="input-field h-9 w-full" /></label>
              <label className="block"><span className="mb-1 block text-[10px] font-semibold text-dark-text3">X-axis (group by)</span><input list="klaviyo-chart-columns" value={spec.x} onChange={event => updateChartSpec(index, { x: event.target.value })} placeholder="e.g. Timestamp" className="input-field h-9 w-full" />{chartColumnWarning(spec.x)}</label>
              <div className="grid grid-cols-2 gap-2">{[0, 1].map(slot => <label key={slot} className="block"><span className="mb-1 block text-[10px] font-semibold text-dark-text3">{slot === 0 ? "Value 1 (bars)" : "Value 2 (line)"}</span><input list="klaviyo-chart-columns" value={spec.y[slot] || ""} onChange={event => updateChartSpec(index, { y: slot === 0 ? [event.target.value, spec.y[1] || ""] : [spec.y[0] || "", event.target.value] })} placeholder={slot === 0 ? "e.g. Revenue" : "Optional"} className="input-field h-9 w-full" />{chartColumnWarning(spec.y[slot] || "")}</label>)}</div>
            </div>)}</div></div>
            {!chartColumnOptions.length && <p className="mt-2 text-[9px] text-dark-text3">Add a Sheet URL above to get column suggestions; you can also type column names exactly as they appear in the Sheet.</p>}
            </>}
          </section>}

          {["custom", "klaviyo"].includes(String(templateType)) && <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-xs font-bold text-dark-text">KPI summary cards</h3>
                <p className="mt-1 text-[10px] leading-4 text-dark-text3">
                  Display highlight summary KPI cards above the data table. Only valid numeric columns can be selected (URLs, characters, strings, and dates are excluded).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setKpiCardsEnabled(current => !current)}
                className={kpiCardsEnabled ? "btn-secondary" : "btn-primary"}
              >
                {kpiCardsEnabled ? "Remove KPI cards" : "Add KPI cards"}
              </button>
            </div>
            {kpiCardsEnabled && (
              <div className="mt-3 border-t border-dark-border pt-3">
                <p className="mb-2 text-[10px] font-semibold text-dark-text3">
                  Select which numeric columns to activate as KPI cards:
                </p>
                {numericKpiColumnOptions.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {numericKpiColumnOptions.map(column => {
                      const isSelected = selectedKpiColumns.includes(column);
                      return (
                        <label
                          key={column}
                          className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                            isSelected
                              ? "border-indigo-500/50 bg-indigo-500/15 font-semibold text-indigo-300"
                              : "border-dark-border bg-dark-bg2 text-dark-text3 hover:border-indigo-500/30 hover:text-dark-text"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() =>
                              setSelectedKpiColumns(curr =>
                                isSelected ? curr.filter(c => c !== column) : [...curr, column]
                              )
                            }
                            className="h-3.5 w-3.5 accent-indigo-500"
                          />
                          <span className="truncate">{column}</span>
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <p className="rounded-lg border border-dashed border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-300">
                    No numeric columns found in this data source. Only numeric data fields can be used for KPI cards (not URLs, text, characters, or dates).
                  </p>
                )}
              </div>
            )}
          </section>}

          {configuringNewSource && selectedDataSourceId === "audit" && <section className="rounded-xl border border-indigo-500/40 bg-indigo-500/10 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Audit dashboard quick setup</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Connect one Google Sheet, then choose one or more tabs to create together.</p></div><span className="rounded-md bg-indigo-500/15 px-2 py-1 text-[9px] font-bold text-indigo-300">One Sheet URL</span></div>
            <div className="mt-3 grid grid-cols-1 gap-2 border-t border-indigo-500/20 pt-3 md:grid-cols-[minmax(0,1fr)_260px]"><label><span className="mb-1 block text-[10px] font-semibold text-dark-text3">Google Sheet URL</span><input type="url" required value={sources[0]?.sheetUrl || ""} onChange={event => { const current = sources[0] || newSource(); setSources([{ ...current, sheetUrl: event.target.value, tabName: "", selectedTabs: [], loadedUrl: "", availableTabs: [] }]); setSheetColumns([]); setSheetFilterColumns(["Main Category", "Subcategory", "Priority"]); setDefaultFilters({}); setFilterConfigTouched(false); }} placeholder="https://docs.google.com/spreadsheets/d/..." className="input-field h-9 w-full" /></label><div className="relative" ref={openTabsSourceKey === sources[0]?.key ? tabsDropdownRef : undefined}><span className="mb-1 block text-[10px] font-semibold text-dark-text3">Dashboard tabs {sources[0]?.fetching && <span className="normal-case text-indigo-400">Loading…</span>}</span><button type="button" disabled={!sources[0]?.availableTabs.length} onClick={() => setOpenTabsSourceKey(current => current === sources[0]?.key ? null : (sources[0]?.key || null))} className="input-field flex h-9 w-full items-center justify-between gap-2 text-left disabled:opacity-60"><span className="truncate">{sources[0]?.availableTabs.length ? `${sources[0]?.selectedTabs.length || 0} of ${sources[0]?.availableTabs.length} tabs selected` : sources[0]?.fetching ? "Loading tabs…" : "Enter Sheet URL first"}</span><ChevronDown size={13} className={`shrink-0 transition-transform ${openTabsSourceKey === sources[0]?.key ? "rotate-180" : ""}`} /></button>{openTabsSourceKey === sources[0]?.key && Boolean(sources[0]?.availableTabs.length) && <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-60 space-y-1 overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl">{sources[0].availableTabs.map(tab => { const checked = sources[0].selectedTabs.includes(tab); return <label key={tab} className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-[11px] text-dark-text2 hover:bg-dark-bg3"><input type="checkbox" checked={checked} onChange={event => { const current = sources[0]; const selectedTabs = event.target.checked ? [...current.selectedTabs, tab] : current.selectedTabs.filter(item => item !== tab); setSources([{ ...current, selectedTabs, tabName: selectedTabs[0] || "" }]); setSheetColumns([]); setSheetFilterColumns(["Main Category", "Subcategory", "Priority"]); setDefaultFilters({}); setFilterConfigTouched(false); }} className="accent-indigo-500" /><span className="truncate" title={tab}>{tab}</span></label>; })}</div>}</div></div>
            <p className="mt-2 text-[9px] leading-4 text-dark-text3">The same Sheet URL powers live rows, cell and Info-tab editing, and the shared Tags workspace. No additional Sheet URL is required.</p>
          </section>}

          {configuringNewSource && selectedDataSourceId === "products" && <section className={`rounded-xl border p-4 ${productsQuickSetup ? "border-violet-500/35 bg-violet-500/[0.06]" : "border-dark-border bg-dark-bg/35"}`}>
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Products dashboard quick setup</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Reuse the existing Shopify, GA4, GMC and database-backed Products data, joined by Style Number.</p></div>{productsQuickSetup ? <button type="button" onClick={() => setProductsQuickSetup(false)} className="btn-secondary">Use custom setup</button> : <button type="button" disabled={!productsPreset?.default_providers.length} onClick={() => void enableTemplateQuickSetup("products")} className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-violet-600 px-3 text-[11px] font-bold text-white shadow-sm transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-45"><Link2 size={12} />Use quick setup</button>}</div>
            {productsQuickSetup && <div className="mt-4 space-y-4 border-t border-violet-500/20 pt-4">
              <label className="block max-w-xs"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Automatic sync</span><select value={presetSchedule} onChange={event => setPresetSchedule(Number(event.target.value))} className="input-field h-10 w-full"><option value={0}>Manual only</option><option value={15}>Every 15 minutes</option><option value={60}>Every hour</option><option value={360}>Every 6 hours</option><option value={1440}>Every day</option></select></label>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">{connectionCatalog?.providers.filter(provider => productsPreset?.providers.includes(provider.id)).map(provider => { const checked = selectedProviders.includes(provider.id); const sourceLabel = provider.group === "shopify" ? "Shopify" : provider.group === "ga4" ? "GA4" : provider.group === "gmc" ? "GMC" : "Database"; return <label key={provider.id} className={`cursor-pointer rounded-lg border p-3 transition-colors ${checked ? "border-violet-500/40 bg-violet-500/[0.08]" : "border-dark-border bg-dark-bg2 hover:border-violet-500/25"}`}><span className="flex items-center gap-2"><input type="checkbox" checked={checked} onChange={event => setSelectedProviders(current => event.target.checked ? [...current, provider.id] : current.filter(id => id !== provider.id))} className="accent-violet-600" /><span className="text-xs font-semibold text-dark-text">{sourceLabel} · {provider.label}</span></span><span className="mt-2 block text-[10px] leading-4 text-dark-text3">{provider.description}</span></label>; })}</div>
              <div className={`rounded-lg border p-3 transition-colors ${productSheetEnabled ? "border-violet-500/40 bg-violet-500/[0.08]" : "border-dark-border bg-dark-bg2"}`}>
                <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={productSheetEnabled} onChange={event => setProductSheetEnabled(event.target.checked)} className="accent-violet-600" /><Sheet size={14} className="text-violet-400" /><span className="text-xs font-semibold text-dark-text">Google Sheets · Product enrichment</span></label>
                {productSheetEnabled && <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,2fr)_minmax(160px,1fr)]"><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Sheet URL</span><input type="url" value={productSheetUrl} onChange={event => setProductSheetUrl(event.target.value)} placeholder="https://docs.google.com/spreadsheets/d/..." className="input-field h-9 w-full" /></label><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Tab name</span><input value={productSheetTab} onChange={event => setProductSheetTab(event.target.value)} className="input-field h-9 w-full" /></label></div>}
                <span className="mt-2 block text-[10px] leading-4 text-dark-text3">The Sheet must contain a Style Number header. Matching Product column headers are merged into that style; omitted columns are left unchanged.</span>
              </div>
              <p className="text-[10px] text-dark-text3">Each connection writes only its own fields into the same stored product rows. Shopify runs first and Google Sheets runs last, so enrichment cannot create incorrect cross-source matches.</p>
            </div>}
          </section>}

          {selectedDataSourceId === "inventory" ? <>{templateType !== "inventory" && <section className="rounded-xl border border-indigo-300 dark:border-indigo-500/40 p-4 text-xs"><p>These view settings apply to the Inventory workspace template. Your selected template currently uses its own layout.</p><button type="button" className="btn-secondary mt-2" onClick={()=>setTemplateType("inventory")}>Use Inventory workspace template</button></section>}<InventoryBuilderSetup value={inventorySetup} onChange={setInventorySetup} /></> : templateType === "inventory" ? <section className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 p-4 text-xs text-dark-text2"><strong>Inventory workspace</strong><p className="mt-2">Choose Inventory as both source and template for Availability, Needs Attention and Vendor Updates. Configure warehouse locations, size/color options and shared stock mappings inside the page. Other source/template combinations retain your selected data.</p></section> : (inventoryUpdateTemplate || templateType === "inventory_update") && <InventoryUpdateTemplateSetup nativeSource={inventoryUpdateTemplate} />}

          {configuringNewSource && shippingTemplate && <section className="rounded-xl border border-sky-200 dark:border-sky-500/30 bg-sky-50/70 dark:bg-sky-500/10 p-4">
            <div className="flex items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-sky-100 dark:bg-sky-500/20 text-sky-700 dark:text-sky-300"><Truck size={17} /></span><div><h3 className="text-xs font-bold text-dark-text">Shipping connection</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Shipping reads order and tracking data directly from ShipStation.</p></div></div>
            <div className={`mt-4 rounded-lg border bg-dark-bg2 p-3 ${shippingDependenciesError ? "border-amber-200 dark:border-amber-500/30" : "border-dark-border"}`}><div className="flex items-center justify-between gap-2"><span className="text-[11px] font-bold text-dark-text">ShipStation API</span><span className={`rounded-full px-2 py-0.5 text-[9px] font-bold ${shippingDependencies?.shipstation_configured ? "bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300"}`}>{shippingDependenciesLoading ? "Checking" : shippingDependencies?.shipstation_configured ? "Configured" : "Backend setup"}</span></div><p className="mt-1.5 text-[9px] leading-4 text-dark-text3">Managed securely by the backend. API credentials are never entered or displayed here.</p>{shippingDependenciesError && <p className="mt-1.5 text-[9px] leading-4 text-amber-700 dark:text-amber-300">{shippingDependenciesError}</p>}</div>
          </section>}

          {configuringNewSource && workfolioSource && <section className="rounded-xl border border-indigo-500/35 bg-indigo-500/[0.07] p-4"><div className="flex items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-indigo-500/15 text-indigo-500"><Users size={17} /></span><div><h3 className="text-xs font-bold text-dark-text">Workfolio connection</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Uses the existing Workfolio integration and access permissions. No Sheet, provider or database setup is required.</p></div></div></section>}
          {configuringNewSource && listingSource && <section className="rounded-xl border border-indigo-500/35 bg-indigo-500/[0.07] p-4"><div className="flex items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-indigo-500/15 text-indigo-500"><FileText size={17} /></span><div><h3 className="text-xs font-bold text-dark-text">Listing connection</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Uses the existing Viktor listing workflow. No Sheet, provider or database setup is required.</p></div></div></section>}
          {configuringNewSource && oosTemplate && <section className="rounded-xl border border-amber-500/35 bg-amber-500/[0.07] p-4"><div className="flex items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-amber-500/15 text-amber-300"><PackageX size={17} /></span><div><h3 className="text-xs font-bold text-dark-text">Out of Stock connection</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Uses the synced ShipStation OOS sheet already loaded in Listing Maintenance. Styles are grouped in the table; color, size, order date and reported date open in a popup. Notes stay in the dashboard database.</p></div></div></section>}

          {configuringNewSource && !["collection", "products", "klaviyo", "audit", "shipping", "workfolio", "listing", "oos", "manual"].includes(selectedDataSourceId) && selectedTemplatePreset && <section className={`rounded-xl border p-4 ${quickSetupTemplate === selectedDataSourceId ? "border-indigo-500/40 bg-indigo-500/10" : "border-dark-border bg-dark-bg/35"}`}>
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">{selectedTemplatePreset.label} quick setup</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">Create the schema, connections and initial workspace from this registered data source.</p></div>{quickSetupTemplate === selectedDataSourceId ? <button type="button" onClick={() => setQuickSetupTemplate(null)} className="btn-secondary">Use custom setup</button> : <button type="button" disabled={!selectedTemplatePreset.default_providers.length} onClick={() => void enableTemplateQuickSetup(selectedDataSourceId)} className="btn-primary disabled:cursor-not-allowed disabled:opacity-45"><Link2 size={12} />Use quick setup</button>}</div>
            {quickSetupTemplate === selectedDataSourceId && <div className="mt-4 space-y-4 border-t border-indigo-500/20 pt-4">
              <label className="block max-w-xs"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Automatic sync</span><select value={presetSchedule} onChange={event => setPresetSchedule(Number(event.target.value))} className="input-field h-10 w-full"><option value={0}>Manual only</option><option value={15}>Every 15 minutes</option><option value={60}>Every hour</option><option value={360}>Every 6 hours</option><option value={1440}>Every day</option></select></label>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">{connectionCatalog?.providers.filter(provider => selectedTemplatePreset.providers.includes(provider.id)).map(provider => { const checked = selectedProviders.includes(provider.id); return <label key={provider.id} className={`cursor-pointer rounded-lg border p-3 transition-colors ${checked ? "border-indigo-500/40 bg-indigo-500/10" : "border-dark-border bg-dark-bg2 hover:border-indigo-500/25"}`}><span className="flex items-center gap-2"><input type="checkbox" checked={checked} onChange={event => setSelectedProviders(current => event.target.checked ? [...current, provider.id] : current.filter(id => id !== provider.id))} className="accent-indigo-500" /><span className="text-xs font-semibold text-dark-text">{provider.label}</span></span><span className="mt-2 block text-[10px] leading-4 text-dark-text3">{provider.description}</span></label>; })}</div>
              {adsQuickSetup && <div className={`rounded-lg border p-3 transition-colors ${productSheetEnabled ? "border-indigo-500/40 bg-indigo-500/[0.08]" : "border-dark-border bg-dark-bg2"}`}>
                <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={productSheetEnabled} onChange={event => { setProductSheetEnabled(event.target.checked); if (!event.target.checked) { const presetNames = new Set(selectedTemplatePreset.columns.map(column => column.name.toLocaleLowerCase())); const remainingPinColumns = new Set(productTabs.filter(tab => tab.id !== "sheet-data").flatMap(tab => tab.columns)); if (quickSetupSharedKey) remainingPinColumns.add(quickSetupSharedKey); setDatabaseColumns(current => current.filter(column => presetNames.has(column.name.toLocaleLowerCase()))); setAdsSheetColumns([]); setProductTabs(current => current.filter(tab => tab.id !== "sheet-data")); setPinnedColumnsByTab(current => ({ all: (current.all ?? Array.from(new Set(Object.values(current).flat()))).filter(column => remainingPinColumns.has(column)) })); } }} className="accent-indigo-500" /><Sheet size={14} className="text-indigo-400" /><span className="text-xs font-semibold text-dark-text">Add a Google Sheet as a new tab</span></label>
                {productSheetEnabled && <div className="mt-3 space-y-3"><div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,2fr)_minmax(160px,1fr)_auto]"><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Sheet URL</span><input type="url" value={productSheetUrl} onChange={event => { setProductSheetUrl(event.target.value); setAdsSheetColumns([]); }} placeholder="https://docs.google.com/spreadsheets/d/..." className="input-field h-9 w-full" /></label><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Sheet tab</span><input value={productSheetTab} onChange={event => { setProductSheetTab(event.target.value); setAdsSheetColumns([]); }} className="input-field h-9 w-full" /></label><button type="button" disabled={adsSheetLoading || !productSheetUrl.trim() || !productSheetTab.trim()} onClick={() => void loadAdsSheetTab()} className="btn-secondary mt-5 h-9 whitespace-nowrap"><RefreshCw size={11} className={adsSheetLoading ? "animate-spin" : ""} />{adsSheetLoading ? "Loading" : adsSheetColumns.length ? "Reload columns" : "Load columns"}</button></div>{adsSheetColumns.length > 0 && <div className="rounded-md border border-indigo-500/25 bg-indigo-500/10 px-3 py-2 text-[10px] text-indigo-600 dark:text-indigo-400">New tab ready: {productSheetTab.trim()} · {adsSheetColumns.length} Sheet columns found</div>}<p className="text-[10px] leading-4 text-dark-text3">The Sheet must contain a <span className="font-semibold text-dark-text2">Campaign</span> column. New Sheet-only columns become fields in this tab and synchronize through the shared connection system.</p></div>}
              </div>}
            </div>}
          </section>}

          {selectedDataSourceId === "manual" && <section>
            <h3 className="mb-2 text-xs font-bold text-dark-text">Data Source</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button type="button" disabled={quickSetup} onClick={() => { setCollectionQuickSetup(false); setProductsQuickSetup(false); if (sourceType !== "sheet") { setSourceType("sheet"); setDefaultFilters({}); setFilterConfigTouched(false); } }} className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${sourceType === "sheet" ? "border-indigo-500/50 bg-indigo-500/10" : "border-dark-border bg-dark-bg/40 hover:bg-dark-bg3"}`}><Sheet size={17} className="text-indigo-500" /><span><span className="block text-xs font-semibold text-dark-text">Google Sheets</span><span className="block text-[10px] text-dark-text3">Read live rows from one or more tabs</span></span></button>
              <button type="button" onClick={() => { if (sourceType !== "database") { setSourceType("database"); setDefaultFilters({}); } }} className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-colors ${sourceType === "database" ? "border-indigo-500/50 bg-indigo-500/10" : "border-dark-border bg-dark-bg/40 hover:bg-dark-bg3"}`}><Database size={17} className="text-indigo-400" /><span><span className="block text-xs font-semibold text-dark-text">Application Database</span><span className="block text-[10px] text-dark-text3">Create and manage rows inside this dashboard</span></span></button>
            </div>
            {initialPage && <p className="mt-2 text-[10px] text-amber-400/80">Changing the data source requires confirmation when you save.</p>}
          </section>}

          {configuringNewSource && sourceType === "database" && !quickSetup && !shippingTemplate && !managedSource && !inventoryUpdateTemplate && !oosTemplate && <section className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
            <div className="mb-3"><h3 className="text-xs font-bold text-dark-text">How will data arrive?</h3><p className="mt-0.5 text-[10px] text-dark-text3">Choose the starting method. You can add more connections later without changing this page’s database source.</p></div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{([
              ["manual", "Manual & paste", "Forms, inline editing, paste or Sheet import"],
              ["api", "REST API", "Pull JSON records now or on a schedule"],
            ] as [InitialDatabaseInput, string, string][]).map(([kind, label, description]) => <button key={kind} type="button" onClick={() => setInitialDatabaseInput(kind)} className={`rounded-lg border p-3 text-left ${initialDatabaseInput === kind ? "border-indigo-500 bg-indigo-500/10" : "border-dark-border bg-dark-bg2 hover:border-indigo-500/40"}`}><span className="block text-xs font-semibold text-dark-text">{label}</span><span className="mt-1 block text-[10px] leading-4 text-dark-text3">{description}</span></button>)}</div>
            {initialDatabaseInput === "api" && <div className="mt-4 space-y-3 border-t border-dark-border pt-4"><label className="block"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">REST API URL</span><input type="url" value={initialApiUrl} onChange={event => setInitialApiUrl(event.target.value)} placeholder="https://api.example.com/customers" className="input-field h-10 w-full" /></label><div className="grid grid-cols-1 gap-3 md:grid-cols-3"><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Records path</span><input value={initialApiRecordsPath} onChange={event => setInitialApiRecordsPath(event.target.value)} placeholder="data.items (or blank)" className="input-field h-10 w-full" /></label><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Authentication</span><select value={initialApiAuth} onChange={event => setInitialApiAuth(event.target.value as typeof initialApiAuth)} className="input-field h-10 w-full"><option value="none">None</option><option value="bearer">Bearer token</option><option value="api_key">API key</option></select></label><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Automatic sync</span><select value={initialApiSchedule} onChange={event => setInitialApiSchedule(Number(event.target.value))} className="input-field h-10 w-full"><option value={0}>Manual only</option><option value={15}>Every 15 minutes</option><option value={60}>Every hour</option><option value={360}>Every 6 hours</option><option value={1440}>Every day</option></select></label></div>{initialApiAuth !== "none" && <label className="block"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">{initialApiAuth === "bearer" ? "Bearer token" : "API key"}</span><input type="password" value={initialApiSecret} onChange={event => setInitialApiSecret(event.target.value)} placeholder="Paste credential" className="input-field h-10 w-full" /></label>}<p className="text-[10px] text-dark-text3">Incoming field names will match the database columns below automatically. More mapping and pagination options are available later in the Connection tab.</p></div>}
          </section>}

          {configuringNewSource && sourceType === "sheet" && !singleSheetQuickSetup && !isOrderSource && <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div className="mb-3 flex items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Google Sheet Sources</h3><p className="mt-0.5 text-[10px] text-dark-text3">All tabs are registered. Choose which ones are visible now; hidden tabs can be enabled later in Customize.</p></div><button type="button" onClick={() => { setSources(current => [...current, newSource()]); setSheetColumns([]); setSheetFilterColumns([]); setDefaultFilters({}); setFilterConfigTouched(false); }} className="btn-secondary"><Plus size={12} />Add sheet</button></div>
            <div className="space-y-3">{sources.map((source, index) => <div key={source.key} className="relative grid grid-cols-1 gap-3 rounded-lg border border-dark-border bg-dark-bg2 p-3 md:grid-cols-[minmax(0,2fr)_minmax(220px,1fr)]">
              <button type="button" onClick={() => { setSources(current => current.filter(item => item.key !== source.key)); setOpenTabsSourceKey(current => current === source.key ? null : current); setSheetColumns([]); setSheetFilterColumns([]); setDefaultFilters({}); setFilterConfigTouched(false); }} className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-md text-dark-text3 hover:bg-red-500/10 hover:text-red-400" title={`Remove Sheet ${index + 1}`} aria-label={`Remove Sheet ${index + 1}`}><Trash2 size={13} /></button>
              <div><label className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-dark-text3"><Link2 size={11} />Sheet URL {index + 1}</label><input type="url" value={source.sheetUrl} onChange={event => { updateSource(source.key, { sheetUrl: event.target.value, loadedUrl: "", availableTabs: [], selectedTabs: [] }); setSheetColumns([]); setSheetFilterColumns([]); setDefaultFilters({}); setFilterConfigTouched(false); }} placeholder="https://docs.google.com/spreadsheets/d/..." className="input-field h-9 w-full" /></div>
              <div className="relative" ref={openTabsSourceKey === source.key ? tabsDropdownRef : undefined}><label className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Visible page tabs {source.fetching && <span className="normal-case text-indigo-400">Loading…</span>}</label>{source.availableTabs.length ? <><button type="button" onClick={() => setOpenTabsSourceKey(current => current === source.key ? null : source.key)} className="input-field flex h-9 w-full items-center justify-between gap-2 text-left"><span className="truncate">{source.selectedTabs.length} of {source.availableTabs.length} tabs visible</span><ChevronDown size={13} className={`shrink-0 transition-transform ${openTabsSourceKey === source.key ? "rotate-180" : ""}`} /></button>{openTabsSourceKey === source.key && <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-52 space-y-1 overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl">{source.availableTabs.map(tab => { const checked = source.selectedTabs.includes(tab); return <label key={tab} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1.5 text-[11px] text-dark-text2 hover:bg-dark-bg3"><input type="checkbox" checked={checked} disabled={checked && source.selectedTabs.length === 1} onChange={event => { const selectedTabs = event.target.checked ? [...source.selectedTabs, tab] : source.selectedTabs.filter(item => item !== tab); updateSource(source.key, { selectedTabs, tabName: selectedTabs[0] || tab }); setSheetColumns([]); setSheetFilterColumns([]); setDefaultFilters({}); setFilterConfigTouched(false); }} className="accent-indigo-500" /><span className="truncate" title={tab}>{tab}</span></label>; })}</div>}</> : <input value={source.tabName} onChange={event => { updateSource(source.key, { tabName: event.target.value, selectedTabs: event.target.value.trim() ? [event.target.value] : [] }); setSheetColumns([]); setSheetFilterColumns([]); setDefaultFilters({}); setFilterConfigTouched(false); }} className="input-field h-9 w-full" />}</div>
            </div>)}</div>
          </section>}

          </div>

          {sourceType === "sheet" && !isOrderSource && <section id="builder-page-filters" data-builder-step="5" className="scroll-mt-4 rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div className="mb-3 flex items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Page Filters</h3><p className="mt-0.5 text-[10px] text-dark-text3">Choose which Sheet columns appear in the filter toolbar. Clear a default value to remove it.</p></div><button type="button" onClick={() => void loadSheetColumns()} disabled={loadingColumns} className="btn-secondary"><SlidersHorizontal size={12} />{loadingColumns ? "Loading..." : sheetColumns.length ? "Reload columns" : "Load columns"}</button></div>
            {!sheetColumns.length ? <div className="rounded-lg border border-dashed border-dark-border p-4 text-center text-[10px] text-dark-text3">Connect a valid Sheet to load its filter columns automatically.</div> : <div className="custom-scrollbar grid max-h-72 grid-cols-1 gap-2 overflow-y-auto pr-1 md:grid-cols-3">{sheetColumns.map(column => {
              const selected = sheetFilterColumns.includes(column);
              const profile = sheetColumnProfiles.find(item => item.name === column);
              return <div key={column} className="flex min-w-0 flex-col gap-2 rounded-lg border border-dark-border bg-dark-bg2 p-3"><label className="flex min-w-0 cursor-pointer items-center gap-2 text-xs text-dark-text"><input type="checkbox" checked={selected} onChange={event => { setFilterConfigTouched(true); setSheetFilterColumns(current => event.target.checked ? [...current, column] : current.filter(item => item !== column)); if (!event.target.checked) setDefaultFilters(current => { const next = { ...current }; delete next[column]; return next; }); }} className="h-3.5 w-3.5 accent-indigo-500" /><span className="min-w-0 flex-1 truncate" title={column}>{column}</span>{profile && <span title={`${Math.round(profile.confidence * 100)}% confidence from ${profile.sample_count} values`} className="shrink-0 rounded-full border border-sky-500/20 bg-sky-500/10 px-1.5 py-0.5 text-[8px] font-bold uppercase text-sky-300">{profile.type}</span>}</label><div className="flex flex-wrap gap-1">{tabsForFilterColumn(column).map(tabName => <span key={tabName} title={tabName} className="max-w-full truncate rounded-full border border-indigo-500/20 bg-indigo-500/10 px-1.5 py-0.5 text-[8px] font-semibold text-indigo-300">{tabName}</span>)}</div><input disabled={!selected} value={defaultFilters[column] || ""} onChange={event => { setFilterConfigTouched(true); setDefaultFilters(current => ({ ...current, [column]: event.target.value })); }} placeholder="Optional default value" className="input-field h-9 w-full disabled:cursor-not-allowed disabled:opacity-40" /></div>;
            })}</div>}
          </section>}

          {sourceType === "database" && collectionQuickSetup && <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h3 className="text-xs font-bold text-dark-text">Collection columns</h3><p className="mt-1 text-[10px] text-dark-text3">Choose the columns initially shown in the table. All Collection fields remain available in Customize; Collection URL stays selected because it merges Shopify, GA4, and Semrush records.</p></div>
              <div className="flex items-center gap-2"><button type="button" onClick={() => setSelectedCollectionColumns(databaseColumns.map(column => column.name))} className="btn-secondary h-8 px-2.5 text-[9px]">Select all</button><button type="button" onClick={() => setSelectedCollectionColumns(databaseColumns.filter(column => ["Collection URL", "Image", "Collection", "Products", "Collection Type", "Tags Condition", "Inventory Conditions"].includes(column.name)).map(column => column.name))} className="btn-secondary h-8 px-2.5 text-[9px]">Essential only</button></div>
            </div>
            <div className="mt-3 flex items-center justify-between text-[9px] font-semibold uppercase tracking-wide text-dark-text3"><span>{selectedCollectionColumns.length} of {databaseColumns.length} selected</span><span>Click to show or hide</span></div>
            <div className="mt-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto pr-1">{databaseColumns.map(column => { const selected = selectedCollectionColumns.includes(column.name); const required = column.name === "Collection URL"; return <button key={column.name} type="button" aria-pressed={selected} disabled={required} title={required ? "Required matching key" : selected ? `Hide ${column.name}` : `Show ${column.name}`} onClick={() => setSelectedCollectionColumns(current => selected ? current.filter(name => name !== column.name) : [...current, column.name])} className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[9px] font-semibold transition-colors ${selected ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-300" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:border-indigo-500/40 hover:text-dark-text2"} ${required ? "cursor-not-allowed" : "cursor-pointer"}`}><span className={`grid h-3 w-3 place-items-center rounded-sm border ${selected ? "border-indigo-400 bg-indigo-500 text-white" : "border-dark-border2"}`}>{selected && <Check size={9} strokeWidth={3} />}</span>{column.name}{required && <span className="text-[8px] text-indigo-400">Required</span>}</button>; })}</div>
          </section>}

          {false && sourceType === "database" && klaviyoQuickSetup && <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h3 className="text-xs font-bold text-dark-text">Klaviyo columns</h3><p className="mt-1 text-[10px] text-dark-text3">Choose the columns initially shown in Overview. All Klaviyo fields remain available in Customize; Message stays selected as the stable display key.</p></div>
              <div className="flex items-center gap-2"><button type="button" onClick={() => setProductTabs(current => current.map((tab, index) => index === 0 ? { ...tab, columns: databaseColumns.map(column => column.name).filter(name => name !== "Message") } : tab))} className="btn-secondary h-8 px-2.5 text-[9px]">Select all</button><button type="button" onClick={() => setProductTabs(current => current.map((tab, index) => index === 0 ? { ...tab, columns: [...(klaviyoPreset?.default_tabs?.[0]?.columns || [])] } : tab))} className="btn-secondary h-8 px-2.5 text-[9px]">Essential only</button></div>
            </div>
            <div className="mt-3 flex items-center justify-between text-[9px] font-semibold uppercase tracking-wide text-dark-text3"><span>{1 + (productTabs[0]?.columns.length || 0)} of {databaseColumns.length} selected</span><span>Click to show or hide</span></div>
            <div className="mt-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto pr-1">{databaseColumns.map(column => { const required = column.name === "Message"; const selected = required || Boolean(productTabs[0]?.columns.includes(column.name)); return <button key={column.name} type="button" aria-pressed={selected} disabled={required} title={required ? "Required display key" : selected ? `Hide ${column.name}` : `Show ${column.name}`} onClick={() => setProductTabs(current => current.map((tab, index) => index === 0 ? { ...tab, columns: selected ? tab.columns.filter(name => name !== column.name) : [...tab.columns, column.name] } : tab))} className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[9px] font-semibold transition-colors ${selected ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-300" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:border-indigo-500/40 hover:text-dark-text2"} ${required ? "cursor-not-allowed" : "cursor-pointer"}`}><span className={`grid h-3 w-3 place-items-center rounded-sm border ${selected ? "border-indigo-400 bg-indigo-500 text-white" : "border-dark-border2"}`}>{selected && <Check size={9} strokeWidth={3} />}</span>{column.name}{required && <span className="text-[8px] text-indigo-400">Required</span>}</button>; })}</div>
          </section>}

          {sourceType === "database" && sopQuickSetup && quickSetup && <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div>
              <h3 className="text-xs font-bold text-dark-text">SOP tabs and columns</h3>
              <p className="mt-1 text-[10px] leading-4 text-dark-text3">Choose which built-in SOP tabs are visible. Open a parent, select a child tab, then choose the columns shown in that table. Tabs stay available and are never deleted.</p>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              {([
                { id: "overview" as const, label: "Overview", ids: sopOverviewTabs.map(tab => tab.id) },
                { id: "new_overview" as const, label: "New Overview", ids: sopNewOverviewTabs.map(tab => tab.id) },
                { id: "main" as const, label: "Main", ids: sopMainTabs.map(tab => tab.id) },
              ]).map(parent => {
                const selectedCount = parent.ids.filter(id => sopSelectedTabIds.includes(id)).length;
                const allSelected = Boolean(parent.ids.length) && selectedCount === parent.ids.length;
                return <div key={parent.id} className={`flex items-center gap-2 rounded-xl border p-2 transition-colors ${sopActiveParent === parent.id ? "border-violet-500/50 bg-violet-500/10" : "border-dark-border bg-dark-bg2"}`}>
                  <input type="checkbox" checked={allSelected} aria-label={`Show ${parent.label} tabs`} onChange={() => setSopSelectedTabIds(current => allSelected ? current.filter(id => !parent.ids.includes(id)) : Array.from(new Set([...current, ...parent.ids])))} className="h-4 w-4 shrink-0 accent-violet-600" />
                  <button type="button" onClick={() => setSopActiveParent(parent.id)} className="min-w-0 flex-1 text-left">
                    <span className="block truncate text-[10px] font-bold text-dark-text">{parent.label}</span>
                    <span className="mt-0.5 block text-[9px] text-dark-text3">{selectedCount} of {parent.ids.length} visible</span>
                  </button>
                </div>;
              })}
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-[minmax(180px,.72fr)_minmax(0,2fr)]">
              <div className="max-h-[25rem] space-y-1 overflow-y-auto rounded-xl border border-dark-border bg-dark-bg2 p-2">
                <div className="px-2 pb-1 pt-0.5 text-[9px] font-bold uppercase tracking-wide text-dark-text3">{sopActiveParent === "overview" ? "Overview tabs" : sopActiveParent === "new_overview" ? "New Overview tabs" : "Main tabs"}</div>
                {sopActiveChildTabs.map(tab => {
                  const selected = sopSelectedTabIds.includes(tab.id);
                  return <div key={tab.id} className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 transition-colors ${sopActiveTabId === tab.id ? "border-violet-500/45 bg-violet-500/10" : "border-transparent hover:border-dark-border"}`}>
                    <input type="checkbox" checked={selected} aria-label={`Show ${tab.label}`} onChange={() => setSopSelectedTabIds(current => selected ? current.filter(id => id !== tab.id) : [...current, tab.id])} className="h-3.5 w-3.5 shrink-0 accent-violet-600" />
                    <button type="button" onClick={() => setSopActiveChild(tab.id)} className="min-w-0 flex-1 truncate text-left text-[10px] font-semibold text-dark-text2" title={tab.label}>{tab.label}</button>
                  </div>;
                })}
              </div>
              <div className="min-w-0 rounded-xl border border-dark-border bg-dark-bg2 p-3">
                {sopActiveTab ? <>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div><div className="text-[10px] font-bold text-dark-text">{sopActiveTab.label}</div><div className="mt-0.5 text-[9px] text-dark-text3">{quickSetupSharedKey || "Task"} is always shown · {sopActiveTab.columns.length} optional column{sopActiveTab.columns.length === 1 ? "" : "s"} selected</div></div>
                    <div className="flex items-center gap-1.5"><button type="button" onClick={() => setProductTabs(current => current.map(tab => tab.id === sopActiveTab.id ? { ...tab, columns: Array.from(new Set([...(quickSetupPreset?.default_tabs?.find(item => item.id === tab.id)?.columns || []), ...tab.columns])).filter(column => column !== quickSetupSharedKey) } : tab))} className="btn-secondary h-8 px-2.5 text-[9px]">Select all</button><button type="button" disabled={!sopActiveTab.columns.length} onClick={() => setProductTabs(current => current.map(tab => tab.id === sopActiveTab.id ? { ...tab, columns: [] } : tab))} className="btn-secondary h-8 px-2.5 text-[9px] disabled:opacity-40">Clear optional</button></div>
                  </div>
                  <label className="relative mt-3 block"><Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input value={productColumnSearch} onChange={event => setProductColumnSearch(event.target.value)} placeholder={`Search ${sopActiveTab.label} columns`} className="input-field h-9 w-full pl-8" aria-label={`Search ${sopActiveTab.label} columns`} /></label>
                  <div className="mt-3 grid max-h-64 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                    {quickSetupSharedKey && <label className="flex cursor-not-allowed items-center gap-2 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2.5 py-2 text-[10px] font-semibold text-violet-300"><input type="checkbox" checked readOnly disabled className="h-3.5 w-3.5 accent-violet-600 disabled:opacity-80" /><span className="truncate">{quickSetupSharedKey}</span><span className="ml-auto text-[8px] uppercase tracking-wide text-violet-400">Always</span></label>}
                    {sopAvailableColumns.map(column => {
                      const selected = sopActiveTab.columns.includes(column);
                      return <label key={column} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-[10px] font-semibold transition-colors ${selected ? "border-violet-500/40 bg-violet-500/10 text-violet-300" : "border-dark-border bg-dark-bg text-dark-text2 hover:border-violet-500/35 hover:bg-violet-500/[0.04]"}`}><input type="checkbox" checked={selected} onChange={event => setProductTabs(current => current.map(tab => tab.id === sopActiveTab.id ? { ...tab, columns: event.target.checked ? [...tab.columns, column] : tab.columns.filter(name => name !== column) } : tab))} className="h-3.5 w-3.5 shrink-0 accent-violet-600" /><span className="truncate" title={column}>{column}</span></label>;
                    })}
                    {!sopAvailableColumns.length && <span className="col-span-full px-2 py-4 text-center text-[10px] text-dark-text3">No columns match your search.</span>}
                  </div>
                </> : <div className="grid min-h-32 place-items-center text-[10px] text-dark-text3">Choose a SOP tab to configure its columns.</div>}
              </div>
            </div>
          </section>}

          {sourceType === "database" && quickSetupUsesManagedTabs && quickSetup && !sopQuickSetup && <CustomPageTabColumnMapper
            sourceLabel={quickSetupDefinition?.label || "source"}
            tabs={productTabs}
            columns={managedSelectableColumns.map(column => column.name)}
            sharedKey={quickSetupSharedKey}
            allowReuse={allowManagedColumnReuse}
            overviewLabel={managedOverviewLabel}
            search={productColumnSearch}
            onSearchChange={setProductColumnSearch}
            onTabsChange={setProductTabs}
          />}

          {false && sourceType === "database" && quickSetupUsesManagedTabs && quickSetup && !klaviyoQuickSetup && !sopQuickSetup && <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">{quickSetupDefinition?.label} tabs and columns</h3><p className="mt-1 text-[10px] text-dark-text3">{managedOverviewLabel} is always first. Create other tabs only when needed. {allowManagedColumnReuse ? "Metrics may be reused where another tab needs the same field." : `Each field can belong to one tab; ${quickSetupSharedKey || "the record key"} is shown automatically in every tab.`}</p></div><button type="button" onClick={() => setProductTabs(current => [...current, { id: `tab-${Date.now().toString(36)}`, label: `Tab ${current.length + 1}`, columns: [] }])} className="btn-secondary"><Plus size={12} />Add tab</button></div>
            <label className="relative mt-3 block"><Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input value={productColumnSearch} onChange={event => setProductColumnSearch(event.target.value)} placeholder="Search columns" className="input-field h-9 w-full pl-8" aria-label={`Search ${quickSetupDefinition?.label || "template"} columns`} /></label>
            <div className="mt-3 space-y-3">{productTabs.map((tab, tabIndex) => {
              const assignedElsewhere = new Set(productTabs.filter(item => item.id !== tab.id).flatMap(item => item.columns));
              const availableForTab = managedSelectableColumns.filter(column => allowManagedColumnReuse || !assignedElsewhere.has(column.name)).map(column => column.name);
              return <div key={tab.id} className="rounded-xl border border-dark-border bg-dark-bg2 p-3">
                <div className="flex flex-wrap items-center gap-2"><input value={tabIndex === 0 ? managedOverviewLabel : tab.label} disabled={tabIndex === 0} onChange={event => setProductTabs(current => current.map(item => item.id === tab.id ? { ...item, label: event.target.value } : item))} className="input-field h-9 min-w-40 flex-1 disabled:cursor-not-allowed disabled:opacity-80" aria-label={`Tab ${tabIndex + 1} name`} /><button type="button" onClick={() => setProductTabs(current => current.map(item => item.id === tab.id ? { ...item, columns: availableForTab } : item))} className="btn-secondary h-8 px-2.5 text-[9px]">Select all</button><button type="button" disabled={!tab.columns.length} onClick={() => setProductTabs(current => current.map(item => item.id === tab.id ? { ...item, columns: [] } : item))} className="btn-secondary h-8 px-2.5 text-[9px] disabled:opacity-40">Clear all</button><button type="button" disabled={tabIndex === 0} onClick={() => setProductTabs(current => current.filter(item => item.id !== tab.id))} className="grid h-9 w-9 place-items-center rounded-lg text-dark-text3 hover:bg-red-500/10 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-30" title={tabIndex === 0 ? `${managedOverviewLabel} cannot be removed` : "Remove tab"}><Trash2 size={14} /></button></div>
                <div className="mt-3 grid max-h-44 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                  {[...(productsQuickSetup ? ["Edit"] : []), quickSetupSharedKey].filter(Boolean).map(label => <label key={label} className="flex cursor-not-allowed items-center gap-2 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2.5 py-2 text-[10px] font-semibold text-violet-300"><input type="checkbox" checked readOnly disabled className="h-3.5 w-3.5 accent-violet-600 disabled:opacity-80" /><span className="truncate">{label}</span><span className="ml-auto text-[8px] uppercase tracking-wide text-violet-400">Always</span></label>)}
                  {managedSelectableColumns.map(column => {
                    const selected = tab.columns.includes(column.name);
                    const unavailable = !allowManagedColumnReuse && assignedElsewhere.has(column.name);
                    return <label key={column.name} className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-[10px] font-semibold transition-colors ${unavailable ? "cursor-not-allowed border-dark-border bg-dark-bg text-dark-text3 opacity-35" : selected ? "cursor-pointer border-violet-500/40 bg-violet-500/10 text-violet-300" : "cursor-pointer border-dark-border bg-dark-bg text-dark-text2 hover:border-violet-500/35 hover:bg-violet-500/[0.04]"}`}><input type="checkbox" checked={selected} disabled={unavailable} onChange={event => setProductTabs(current => current.map(item => item.id === tab.id ? { ...item, columns: event.target.checked ? [...item.columns, column.name] : item.columns.filter(name => name !== column.name) } : item))} className="h-3.5 w-3.5 shrink-0 accent-violet-600" /><span className="truncate" title={column.name}>{column.name}</span>{unavailable && <span className="ml-auto text-[8px] uppercase tracking-wide">Other tab</span>}</label>;
                  })}
                  {!managedSelectableColumns.length && <span className="col-span-full px-2 py-4 text-center text-[10px] text-dark-text3">No columns match your search.</span>}
                </div>
                <div className="mt-2 text-[9px] text-dark-text3">{quickSetupSharedKey || "Record key"} is always shown · {tab.columns.length} optional column{tab.columns.length === 1 ? "" : "s"} selected</div>
              </div>;
            })}</div>
          </section>}

          {sourceType === "database" && quickSetup && quickSetupUsesManagedTabs && (() => {
            const pinTabs = sopQuickSetup ? productTabs.filter(tab => sopSelectedTabIds.includes(tab.id)) : productTabs;
            const tabsByColumn = new Map<string, string[]>();
            pinTabs.forEach(tab => [...(quickSetupSharedKey ? [quickSetupSharedKey] : []), ...tab.columns].forEach(column => {
              tabsByColumn.set(column, [...(tabsByColumn.get(column) || []), tab.label]);
            }));
            const candidates = Array.from(tabsByColumn.keys());
            const selectedPinned = (pinnedColumnsByTab.all ?? Array.from(new Set(Object.values(pinnedColumnsByTab).flat())))
              .filter(column => tabsByColumn.has(column));
            const pinnedCountForTab = (tab: ProductTabDraft) => selectedPinned.filter(column => column === quickSetupSharedKey || tab.columns.includes(column)).length;
            return <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Pinned columns</h3><p className="mt-1 text-[10px] text-dark-text3">Choose columns once. Each selection is pinned automatically in every tab where that column appears, up to two per tab.</p></div><span className="rounded-full bg-indigo-500/10 px-2.5 py-1 text-[9px] font-bold text-indigo-600 dark:text-indigo-400">{selectedPinned.length} selected</span></div>
              <div className="mt-3 flex max-h-44 flex-wrap gap-1.5 overflow-y-auto pr-1">{candidates.map(column => {
                const selected = selectedPinned.includes(column);
                const matchingTabs = pinTabs.filter(tab => column === quickSetupSharedKey || tab.columns.includes(column));
                const atCapacity = !selected && matchingTabs.some(tab => pinnedCountForTab(tab) >= 2);
                const tabLabels = tabsByColumn.get(column) || [];
                return <button key={column} type="button" disabled={atCapacity} title={atCapacity ? `A matching tab already has two pinned columns: ${tabLabels.join(", ")}` : `Used in: ${tabLabels.join(", ")}`} onClick={() => setPinnedColumnsByTab(current => { const existing = (current.all ?? Array.from(new Set(Object.values(current).flat()))).filter(item => candidates.includes(item)); return { all: existing.includes(column) ? existing.filter(item => item !== column) : [...existing, column] }; })} className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[9px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${selected ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-600 dark:text-indigo-400" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:border-indigo-500/40 hover:text-dark-text2"}`}>{selected ? <PinOff size={10} /> : <Pin size={10} />}<span>{column}</span><span className="max-w-36 truncate text-[8px] font-normal opacity-60">{tabLabels.join(", ")}</span></button>;
              })}</div>
            </section>;
          })()}

          {configuringNewSource && !quickSetupUsesManagedTabs && !managedSource && !shippingTemplate && !inventoryUpdateTemplate && !oosTemplate && (() => {
            const candidates = isOrderSource ? orderColumns : sourceType === "sheet" ? sheetColumns : databaseColumns.map(column => column.name.trim()).filter(Boolean);
            if (!candidates.length && !isOrderSource) return null;
            const pinned = (pinnedColumnsByTab.all || []).filter(column => candidates.includes(column)).slice(0, 2);
            return <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4"><div className="flex items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Pinned columns</h3><p className="mt-1 text-[10px] text-dark-text3">Choose up to two columns to keep joined at the left edge.</p></div><span className="text-[9px] text-dark-text3">{pinned.length}/2 pinned</span></div>{isOrderSource && !candidates.length && <p className="mt-2 text-xs text-dark-text3">Check the workbook first to choose pinned columns.</p>}<div className="mt-3 flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">{candidates.map(column => { const selected = pinned.includes(column); return <button key={column} type="button" onClick={() => setPinnedColumnsByTab(current => { const existing = (current.all || []).filter(item => candidates.includes(item)); return { ...current, all: existing.includes(column) ? existing.filter(item => item !== column) : [...existing, column].slice(-2) }; })} className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[9px] font-semibold transition-colors ${selected ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-300" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:border-indigo-500/40 hover:text-dark-text2"}`}>{selected ? <PinOff size={10} /> : <Pin size={10} />}{column}</button>; })}</div></section>;
          })()}

          {selectedDataSourceId && sourceType === "database" && !quickSetup && !shippingTemplate && !managedSource && !inventoryUpdateTemplate && !oosTemplate && <section className="rounded-xl border border-dark-border bg-dark-bg/35 p-4">
            <div className="mb-3 flex items-center justify-between gap-3"><div><h3 className="text-xs font-bold text-dark-text">Database Columns</h3><p className="mt-0.5 text-[10px] text-dark-text3">These fields define every record stored for this page.</p></div><button type="button" onClick={() => setDatabaseColumns(current => [...current, newDatabaseColumn()])} className="btn-secondary"><Plus size={12} />Add column</button></div>
            {!databaseColumns.length && <div className="rounded-lg border border-dashed border-dark-border px-3 py-5 text-center text-[10px] text-dark-text3">No manual columns added. Choose a template quick setup above, or add the first database column.</div>}
            <div className="space-y-3">{databaseColumns.map((column, index) => <div key={column.key} className="grid grid-cols-1 gap-3 rounded-lg border border-dark-border bg-dark-bg2 p-3 md:grid-cols-[minmax(160px,1.4fr)_minmax(120px,.8fr)_auto_auto_32px] md:items-end">
              <div><label className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Column {index + 1}</label><input value={column.name} disabled={column.persisted} title={column.persisted ? "Existing column names are fixed to preserve stored row data" : undefined} onChange={event => { const previousName = column.name; const nextName = event.target.value; updateDatabaseColumn(column.key, { name: nextName }); setDefaultFilters(current => { if (!(previousName in current)) return current; const next = { ...current }; next[nextName] = next[previousName]; delete next[previousName]; return next; }); }} placeholder="e.g. Status" className="input-field h-9 w-full disabled:cursor-not-allowed disabled:opacity-70" /></div>
              <div><label className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Type</label><select value={column.type} onChange={event => updateDatabaseColumn(column.key, { type: event.target.value as DatabaseColumnType })} className="input-field h-9 w-full"><option value="text">Text</option><option value="number">Number</option><option value="date">Date</option><option value="url">URL</option><option value="boolean">Yes / No</option></select></div>
              <label className="flex h-9 items-center gap-2 text-[10px] text-dark-text2"><input type="checkbox" checked={column.required} onChange={event => updateDatabaseColumn(column.key, { required: event.target.checked })} className="accent-indigo-500" />Required</label>
              <label className="flex h-9 items-center gap-2 text-[10px] text-dark-text2"><input type="checkbox" checked={column.filterable} onChange={event => updateDatabaseColumn(column.key, { filterable: event.target.checked })} className="accent-indigo-500" />Filterable</label>
              <button type="button" disabled={databaseColumns.length === 1 || column.persisted} title={column.persisted ? "Existing columns cannot be removed because they may contain stored data" : "Remove column"} onClick={() => { setDatabaseColumns(current => current.filter(item => item.key !== column.key)); setDefaultFilters(current => { const next = { ...current }; delete next[column.name]; return next; }); }} className="flex h-9 w-9 items-center justify-center rounded-lg text-dark-text3 hover:bg-red-500/10 hover:text-red-400 disabled:opacity-30"><Trash2 size={14} /></button>
              {column.filterable && column.name.trim() && <div className="md:col-span-5"><label className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Default filter value <span className="normal-case font-normal">(optional)</span></label><input value={defaultFilters[column.name] || ""} onChange={event => setDefaultFilters(current => ({ ...current, [column.name]: event.target.value }))} placeholder={`Show only records where ${column.name} equals...`} className="input-field h-9 w-full" /></div>}
            </div>)}</div>
          </section>}

          {!initialPage && <section id="builder-page-tools" data-builder-step="6" className="scroll-mt-4 rounded-xl border border-dark-border bg-dark-bg2 p-4"><div className="mb-3 flex items-start gap-3"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-indigo-50 dark:bg-indigo-500/10 text-[11px] font-bold text-indigo-600 dark:text-indigo-400">6</span><div><h3 className="text-xs font-bold text-dark-text">Page tools</h3><p className="mt-0.5 text-[10px] text-dark-text3">Choose the controls available to people using this page.</p></div></div><div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">{toolChoices.map(([key, label, Icon]) => <label key={key} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 transition-colors ${tools[key] ? "border-indigo-200 dark:border-indigo-500/30 bg-indigo-50/70 dark:bg-indigo-500/10" : "border-dark-border bg-dark-bg2 hover:border-indigo-200 dark:hover:border-indigo-500/30"}`}><input type="checkbox" checked={tools[key]} onChange={event => toggleTool(key, event.target.checked)} className="h-3.5 w-3.5 accent-indigo-600" /><Icon size={14} className="text-indigo-500" /><span className="text-[11px] font-semibold text-dark-text">{label}</span></label>)}</div></section>}
          </div>
        </div>
        <div className="flex shrink-0 justify-end gap-3 border-t border-dark-border bg-dark-bg2/95 px-5 py-3.5 backdrop-blur sm:px-6"><button type="button" onClick={onClose} disabled={loading} className="btn-secondary h-9 px-4">Cancel</button><button type="submit" disabled={loading || !reachOutUsersReady || Boolean(reachOutUsersError) || unavailableReachOutUserIds.length > 0} aria-live="polite" className="inline-flex h-9 min-w-32 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 text-xs font-bold text-white shadow-sm shadow-indigo-200 dark:shadow-indigo-950/30 transition-colors hover:bg-indigo-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-70">{loading ? <><span>{initialPage ? "Saving" : shippingTemplate ? "Loading Shipping data" : "Creating"}</span><span className="inline-flex items-end gap-0.5" aria-hidden="true">{[0, 1, 2].map(dot => <span key={dot} className="h-1 w-1 animate-bounce rounded-full bg-current" style={{ animationDelay: `${dot * 140}ms` }} />)}</span></> : <><FileText size={13} />{initialPage ? "Save Changes" : "Create Page"}</>}</button></div>
      </form>
    </ResizableModalFrame>
  </div><SourceChangeConfirmDialog open={sourceChangeConfirmOpen} currentSource={currentDataSourceLabel} nextSource={nextDataSourceLabel} onConfirm={confirmSourceChange} onCancel={cancelSourceChange} /></>;
};
