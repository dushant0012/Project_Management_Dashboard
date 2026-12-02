import ReturnsDetailModal from "./ReturnsDetailModal";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import type { PanelColumnStyle } from "../panelColumns/PanelColumnControls";
import { panelLayoutKey } from "../panelColumns/usePanelColumns";
import { ColumnTrash, DeletedColumns } from "../ColumnTrash";
import ColorableTable from "../table/ColorableTable";
import { OrdersActions, OrdersToolbar } from "../orders/OrdersToolbar";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import { useState, useMemo, useEffect, useRef, useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  RotateCcw, PieChart, RefreshCw,
  ArrowUp, ArrowDown, ArrowUpDown, Package,
  Clock, Hash, Tag, Layers, CheckCircle2, Info, ExternalLink, Download,
  User, DollarSign, MessageSquare, ShoppingBag, Truck, Settings, X
} from "lucide-react";
import { api } from "../../lib/api";
import { loadUserColumns, saveUserColumns } from "../../lib/columnPrefs";
import { formatReturnDate, formatReturnMoney } from "../../lib/returnFormatting";
import ReturnInfo from "./ReturnInfo";
import { PanelColumnControls as PC } from "../panelColumns/PanelColumnControls";
import { PanelRowWorkspaceModal } from "../data-workspace/PanelRowWorkspaceModal";
import {
  statusColor,
  Skeleton,
  ErrorBox,
  EmptyBox
} from "../../pages/ReturnsPage";

export interface RedoRawItem {
  return_id: string;
  order_id?: string;
  order_number: string;
  date: string;
  return_date?: string;
  image_src?: string;
  product_name?: string;
  product_id?: string;
  variant_name?: string;
  sku: string;
  style: string;
  size: string;
  quantity?: number | null;
  price?: number | string | null;
  currency?: string | null;
  customer_email?: string;
  customer_name?: string;
  reason: string;
  status: string;
  return_type?: string;
  customer_comment?: string;
  order_total?: string | number;
  order_discounts?: string | number;
  shipping_cost?: string | number;
  taxes?: string | number;
  order_url?: string | null;
  order_link_reason?: string;
}

export interface RedoRawDataRes {
  start_date: string;
  end_date: string;
  days: number;
  total_items: number;
  total_orders: number;
  total_amount: number;
  top_reason: string;
  items: RedoRawItem[];
}

export interface RedoReturnTabProps {
  data: RedoRawDataRes | null;
  loading: boolean;
  error: string | null;
  fullPageScroll?: boolean;
  canOpenImage?: boolean;
  canManageColumns?: boolean;
  canExport?: boolean;
  title?: string;
  emptyLabel?: string;
  columnsPreferenceKey?: string;
  hideKpis?: boolean;
  renderAction?: (item: RedoRawItem) => ReactNode;
  defaultColumns?: readonly RedoReturnColumnKey[];
  workspacePresentation?: boolean;
  customizationKey?: string;
  canCustomize?: boolean;
  showSearch?: boolean;
  showColumns?: boolean;
}

export type RedoRawSortKey =
  | "date" | "order_number" | "product_name" | "sku" | "style"
  | "size" | "quantity" | "price" | "reason" | "status"
  | "customer_name" | "return_type" | "order_total";

export const REDO_RETURN_COLUMNS = [
  { key: "image", label: "Image" },
  { key: "style", label: "Style", sortKey: "style" },
  { key: "date", label: "Date", sortKey: "date" },
  { key: "order_number", label: "Order #", sortKey: "order_number" },
  { key: "product_id", label: "Product ID" },
  { key: "status", label: "Status", sortKey: "status" },
  { key: "product_name", label: "Product", sortKey: "product_name" },
  { key: "sku", label: "SKU", sortKey: "sku" },
  { key: "size", label: "Size", sortKey: "size" },
  { key: "quantity", label: "Qty", sortKey: "quantity" },
  { key: "price", label: "Item Price", sortKey: "price" },
  { key: "order_total", label: "Order Total", sortKey: "order_total" },
  { key: "reason", label: "Reason", sortKey: "reason" },
  { key: "return_type", label: "Type", sortKey: "return_type" },
  { key: "discounts", label: "Discounts" },
  { key: "shipping", label: "Shipping" },
  { key: "taxes", label: "Taxes" },
  { key: "customer_name", label: "Customer", sortKey: "customer_name" },
  { key: "email", label: "Email" },
] as const;

type RedoReturnColumnKey = typeof REDO_RETURN_COLUMNS[number]["key"];

const DEFAULT_REDO_RETURN_COLUMNS = REDO_RETURN_COLUMNS.reduce((acc, col) => {
  acc[col.key] = true;
  return acc;
}, {} as Record<RedoReturnColumnKey, boolean>);

const REDO_RETURN_COLUMNS_PREF_KEY = "returns.redoReturn.columns";

interface RedoReturnColumnsPreference {
  visibleColumns?: Partial<Record<RedoReturnColumnKey, boolean>>;
}

const REDO_RETURN_COLUMN_ICONS: Record<RedoReturnColumnKey, any> = {
  date: Clock,
  image: Package,
  order_number: Hash,
  customer_name: User,
  product_name: Package,
  sku: Tag,
  style: Tag,
  size: Layers,
  quantity: Hash,
  price: DollarSign,
  order_total: ShoppingBag,
  reason: PieChart,
  return_type: Truck,
  status: CheckCircle2,
  discounts: DollarSign,
  shipping: Truck,
  taxes: Hash,
  product_id: Tag,
  email: Info,
};

const WORKSPACE_COLUMN_WIDTHS: Record<RedoReturnColumnKey, number> = {
  image: 96, style: 144, date: 160, order_number: 160, product_id: 176,
  status: 168, product_name: 280, sku: 184, size: 144, quantity: 112,
  price: 176, order_total: 192, reason: 224, return_type: 144,
  discounts: 176, shipping: 176, taxes: 144, customer_name: 208, email: 256,
};
const NUMERIC_COLUMNS: readonly RedoReturnColumnKey[] = ["quantity", "price", "order_total", "discounts", "shipping", "taxes"];
const WORKSPACE_TEXT_TONES: Record<string, string> = {
  indigo: "text-indigo-700 dark:text-indigo-300", sky: "text-sky-700 dark:text-sky-300",
  emerald: "text-emerald-700 dark:text-emerald-300", amber: "text-amber-700 dark:text-amber-300",
  violet: "text-violet-700 dark:text-violet-300", orange: "text-orange-700 dark:text-orange-300",
};

function fmtAmt(val: string | number | undefined | null, currency?: string | null): string {
  if (val == null || val === "" || val === "0.00" || val === 0) return "—";
  const num = parseFloat(String(val));
  if (isNaN(num) || num === 0) return "—";
  return `${currency ?? "USD"} ${num.toFixed(2)}`;
}

export default function RedoReturnTab({
  data, loading, error, fullPageScroll = false, canOpenImage = true, canManageColumns = true, canExport = true,
  title = "Redo Return Logs", emptyLabel = "No Redo return data found for this date range", columnsPreferenceKey = REDO_RETURN_COLUMNS_PREF_KEY,
  hideKpis = false, renderAction, defaultColumns, workspacePresentation = false, customizationKey = "returns.redo", canCustomize = false,
  showSearch = true, showColumns = true,
}: RedoReturnTabProps) {
  const [columnStyles, setColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>(`${columnsPreferenceKey}.appearance`, {});
  const tableId = `returns-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const defaults = useMemo(() => defaultColumns ? Object.fromEntries(REDO_RETURN_COLUMNS.map(col => [col.key, defaultColumns.includes(col.key)])) as Record<RedoReturnColumnKey, boolean> : DEFAULT_REDO_RETURN_COLUMNS, [defaultColumns]);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<RedoRawSortKey>("date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [showColumnsDropdown, setShowColumnsDropdown] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null);
  const [workspaceRow, setWorkspaceRow] = useState<RedoRawItem | null>(null);
  const permissionRef = useRef({ canOpenImage, canManageColumns, canExport });
  permissionRef.current = { canOpenImage, canManageColumns, canExport };
  useEffect(() => {
    if (!canOpenImage) setPreviewImage(null);
    if (!canManageColumns) setShowColumnsDropdown(false);
  }, [canOpenImage, canManageColumns]);
  const [visibleColumns, setVisibleColumns] = useState<Record<RedoReturnColumnKey, boolean>>(() => ({
    ...defaults,
    ...loadUserColumns<Partial<Record<RedoReturnColumnKey, boolean>>>(columnsPreferenceKey, {}),
  }));
  const [layoutReady, setLayoutReady] = useState(false);
  const [columnPrefsLoaded, setColumnPrefsLoaded] = useState(false);
  const columnsDropdownRef = useRef<HTMLDivElement>(null);
  const columnPrefsSaveTimer = useRef<number | null>(null);
  const perPage = 25;

  const handleSort = (k: RedoRawSortKey) => {
    if (sortKey === k) setSortDir(d => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(k); setSortDir("desc"); }
    setPage(1);
  };

  const filtered = useMemo(() => {
    if (!data?.items) return [];
    let rows = [...data.items];
    if (search.trim()) {
      const q = search.toLowerCase();
      rows = rows.filter(r =>
        (r.order_number || "").toLowerCase().includes(q) ||
        (r.sku || "").toLowerCase().includes(q) ||
        (r.style || "").toLowerCase().includes(q) ||
        (r.customer_email || "").toLowerCase().includes(q) ||
        (r.customer_name || "").toLowerCase().includes(q) ||
        (r.product_name || "").toLowerCase().includes(q) ||
        (r.product_id || "").toLowerCase().includes(q) ||
        (r.reason || "").toLowerCase().includes(q) ||
        (r.return_type || "").toLowerCase().includes(q) ||
        (r.customer_comment || "").toLowerCase().includes(q)
      );
    }
    rows.sort((a, b) => {
      let valA: any = (a as any)[sortKey] ?? "";
      let valB: any = (b as any)[sortKey] ?? "";
      if (["price", "quantity", "order_total"].includes(sortKey)) {
        valA = Number(valA) || 0;
        valB = Number(valB) || 0;
        return sortDir === "desc" ? valB - valA : valA - valB;
      }
      valA = String(valA).toLowerCase();
      valB = String(valB).toLowerCase();
      return sortDir === "desc" ? valB.localeCompare(valA) : valA.localeCompare(valB);
    });
    return rows;
  }, [data, search, sortKey, sortDir]);

  const totalPages = Math.ceil(filtered.length / perPage) || 1;
  useEffect(() => { setPage(value => Math.min(value, totalPages)); }, [totalPages]);
  useEffect(() => { setPage(1); }, [data?.start_date, data?.end_date]);
  const paginated = useMemo(() => {
    const start = (page - 1) * perPage;
    return filtered.slice(start, start + perPage);
  }, [filtered, page]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (columnsDropdownRef.current && !columnsDropdownRef.current.contains(event.target as Node)) {
        setShowColumnsDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!canManageColumns) return;
    let cancelled = false;
    api.getPreference<RedoReturnColumnsPreference>(columnsPreferenceKey)
      .then(({ value }) => {
        if (cancelled || !value?.visibleColumns) return;
        setVisibleColumns({ ...defaults, ...value.visibleColumns });
      })
      .catch(err => console.warn("Failed to load Redo return column preference", err))
      .finally(() => {
        if (!cancelled) setColumnPrefsLoaded(true);
      });

    return () => { cancelled = true; };
  }, [canManageColumns, columnsPreferenceKey, defaults]);

  useEffect(() => {
    if (!canManageColumns) return;
    saveUserColumns(columnsPreferenceKey, visibleColumns);

    if (!columnPrefsLoaded) return;
    if (columnPrefsSaveTimer.current) window.clearTimeout(columnPrefsSaveTimer.current);
    columnPrefsSaveTimer.current = window.setTimeout(() => {
      if (!permissionRef.current.canManageColumns) return;
      api.setPreference<RedoReturnColumnsPreference>(columnsPreferenceKey, { visibleColumns })
        .catch(err => console.warn("Failed to save Redo return column preference", err));
    }, 350);

    return () => {
      if (columnPrefsSaveTimer.current) window.clearTimeout(columnPrefsSaveTimer.current);
    };
  }, [visibleColumns, columnPrefsLoaded, canManageColumns, columnsPreferenceKey]);

  useEffect(() => {
    if (!previewImage) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreviewImage(null);
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [previewImage]);

  useEffect(() => {
    if (!columnPrefsLoaded) return;
    try {
      const user = JSON.parse(localStorage.getItem("tdo_user") || "null");
      const key = panelLayoutKey(customizationKey, user?.id);
      if (key && !localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ hidden: REDO_RETURN_COLUMNS.flatMap((column, index) => visibleColumns[column.key] === false ? [`base:${index}:${column.label}`] : []), order: [], widths: {} }));
    } catch {}
    setLayoutReady(true);
  }, [columnPrefsLoaded, customizationKey]);

  const selectedColumns = useMemo(
    () => REDO_RETURN_COLUMNS.filter(col => visibleColumns[col.key] !== false),
    [visibleColumns]
  );

  const visibleColumnCount = selectedColumns.length;
  const toggleColumn = (key: RedoReturnColumnKey) => {
    if (!canManageColumns) return;
    setVisibleColumns(prev => {
      const isVisible = prev[key] !== false;
      if (isVisible && visibleColumnCount <= 1) return prev;
      return { ...prev, [key]: !isVisible };
    });
  };
  const resetColumns = () => { if (canManageColumns) setVisibleColumns(defaults); };

  const handleExportCSV = () => {
    if (!canExport) return;
    if (!filtered.length) return;
    const headers = [
      "Image", "Style", "Date", "Order #", "Product ID", "Status",
      "Product Name", "SKU", "Size",
      "Qty", "Item Price", "Currency", "Order Total",
      "Reason", "Return Type", "Discounts", "Shipping Cost", "Taxes",
      "Customer Name", "Customer Email", "Customer Comment"
    ];
    const csvRows = [headers];
    filtered.forEach(item => {
      csvRows.push([
        item.image_src || "",
        item.style || "",
        item.date,
        item.order_number,
        item.product_id || "",
        item.status || "",
        item.product_name || "",
        item.sku || "",
        item.size || "",
        item.quantity != null ? String(item.quantity) : "",
        item.price != null ? String(item.price) : "",
        item.currency || "",
        item.order_total != null ? String(item.order_total) : "",
        item.reason || "",
        item.return_type || "",
        item.order_discounts != null ? String(item.order_discounts) : "",
        item.shipping_cost != null ? String(item.shipping_cost) : "",
        item.taxes != null ? String(item.taxes) : "",
        item.customer_name || "",
        item.customer_email || "",
        item.customer_comment || ""
      ]);
    });
    const csvContent = csvRows.map(e => e.map(val => `"${String(val || "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `redo_returns_full_${data?.start_date}_to_${data?.end_date}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const SortIcon = ({ k }: { k: RedoRawSortKey }) => {
    if (sortKey !== k) return <ArrowUpDown size={11} className="shrink-0 text-dark-text3" />;
    return sortDir === "desc"
      ? <ArrowDown size={11} className="shrink-0 text-indigo-400" />
      : <ArrowUp size={11} className="shrink-0 text-indigo-400" />;
  };

  const showLoading = loading && !data;
  const cellClass = (key: RedoReturnColumnKey, legacy: string) => {
    if (!workspacePresentation) return legacy;
    if (key === "image") return "px-3 py-2.5 align-middle whitespace-nowrap";
    return `truncate whitespace-nowrap px-3 py-3 align-middle text-dark-text2 text-center ${NUMERIC_COLUMNS.includes(key) ? "font-mono tabular-nums" : ""} ${["style", "date", "order_number", "product_id", "sku"].includes(key) ? "font-mono" : ""}`;
  };
  const toneClass = (tone: string) => workspacePresentation
    ? tone.replace(/text-(indigo|sky|emerald|amber|violet|orange)-(?:300|400)/g, (_match, color: string) => WORKSPACE_TEXT_TONES[color])
    : tone;

  const kpis = [
    { label: "Total Returned Items", value: showLoading ? "…" : (data?.total_items?.toLocaleString() ?? "0"), icon: RotateCcw, color: "text-indigo-400", bg: "bg-indigo-500/10" },
    { label: "Total Orders", value: showLoading ? "…" : (data?.total_orders?.toLocaleString() ?? "0"), icon: Package, color: "text-sky-400", bg: "bg-sky-500/10" },
    { label: "Total Refund Value", value: showLoading ? "…" : workspacePresentation ? formatReturnMoney(data?.total_amount) : `$${data?.total_amount?.toLocaleString() ?? "0"}`, icon: Hash, color: "text-emerald-400", bg: "bg-emerald-500/10" },
    { label: "Top Return Reason", value: showLoading ? "…" : (data?.top_reason ?? "—"), icon: PieChart, color: "text-amber-400", bg: "bg-amber-500/10" },
  ];

  const returnTypeBadge = (t?: string) => {
    if (!t) return null;
    const cls = t === "exchange"
      ? "bg-violet-500/15 text-violet-300"
      : "bg-sky-500/15 text-sky-300";
    return <span className={`${workspacePresentation ? "inline-block max-w-full truncate rounded-full px-2 py-1 text-[11px]" : "px-1.5 py-0.5 rounded text-[10px]"} font-semibold ${toneClass(cls)}`}>{t}</span>;
  };

  const renderRedoCell = (item: RedoRawItem, key: RedoReturnColumnKey) => {
    switch (key) {
      case "date":
        return <td key={key} className="px-2 py-2 text-dark-text2 font-mono whitespace-nowrap">{item.date}</td>;
      case "image":
        return (
          <td key={key} className="px-2 py-2 whitespace-nowrap">
            {item.image_src ? (
              <div className="relative group/image inline-flex h-11 w-9 items-center justify-center">
                <img
                  src={item.image_src}
                  alt={item.style || item.product_name || "Product image"}
                  className="h-10 w-8 rounded-md border border-dark-border bg-dark-bg3 object-cover"
                  loading="lazy"
                />
                <div className="pointer-events-none absolute left-full top-0 z-40 ml-2 hidden w-44 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xl group-hover/image:block">
                  <img
                    src={item.image_src}
                    alt={item.style || item.product_name || "Product image preview"}
                    className="max-h-72 w-full rounded-lg object-contain"
                    loading="lazy"
                  />
                </div>
              </div>
            ) : (
              <span className="text-dark-text3">-</span>
            )}
          </td>
        );
      case "order_number":
        return (
          <td key={key} className="px-2 py-2 font-semibold text-dark-text whitespace-nowrap">
            {item.order_number ? (
              <a
                href={`https://admin.shopify.com/store/thedressoutlet/orders?query=${item.order_number.replace("#", "")}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-indigo-400 hover:text-indigo-300 hover:underline inline-flex items-center gap-0.5"
              >
                {item.order_number}
                <ExternalLink size={9} className="opacity-70 shrink-0" />
              </a>
            ) : item.order_id || "â€”"}
          </td>
        );
      case "customer_name":
        return (
          <td key={key} className="px-2 py-2 text-dark-text2 whitespace-nowrap max-w-36 truncate" title={item.customer_name || ""}>
            {item.customer_name && item.customer_name.trim() !== "null null" && item.customer_name.trim()
              ? item.customer_name
              : "â€”"}
          </td>
        );
      case "product_name":
        return (
          <td key={key} className="px-2 py-2 text-dark-text2 max-w-52 truncate" title={item.product_name || ""}>
            {item.product_id ? (
              <a
                href={`https://admin.shopify.com/store/thedressoutlet/products/${item.product_id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-dark-text2 hover:text-indigo-300 hover:underline inline-flex items-center gap-0.5"
                title={item.product_name || ""}
              >
                {item.product_name || "â€”"}
                <ExternalLink size={9} className="opacity-50 shrink-0" />
              </a>
            ) : (item.product_name || "â€”")}
          </td>
        );
      case "sku":
        return <td key={key} className="px-2 py-2 text-dark-text font-mono whitespace-nowrap">{item.sku || "â€”"}</td>;
      case "style":
        return <td key={key} className="px-2 py-2 text-dark-text font-semibold whitespace-nowrap">{item.style || "â€”"}</td>;
      case "size":
        return (
          <td key={key} className="px-2 py-2">
            <span className="px-1.5 py-0.5 rounded bg-dark-bg3 text-dark-text3 font-mono text-[10px]">
              {item.size || "N/A"}
            </span>
          </td>
        );
      case "quantity":
        return <td key={key} className="px-2 py-2 text-dark-text2 font-mono text-center">{item.quantity ?? 1}</td>;
      case "price":
        return (
          <td key={key} className="px-2 py-2 text-dark-text2 font-mono whitespace-nowrap">
            {item.price != null && item.price !== "" ? `${item.currency || "USD"}${item.price}` : "â€”"}
          </td>
        );
      case "order_total":
        return <td key={key} className="px-2 py-2 text-emerald-400 font-mono whitespace-nowrap font-semibold">{fmtAmt(item.order_total, item.currency)}</td>;
      case "reason":
        return <td key={key} className="px-2 py-2 text-dark-text2 max-w-40 truncate" title={item.reason}>{item.reason}</td>;
      case "return_type":
        return <td key={key} className="px-2 py-2 whitespace-nowrap">{returnTypeBadge(item.return_type) ?? <span className="text-dark-text3">â€”</span>}</td>;
      case "status":
        return (
          <td key={key} className="px-2 py-2 whitespace-nowrap">
            <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${statusColor(item.status)}`}>
              {item.status.replace(/_/g, " ")}
            </span>
          </td>
        );
      case "discounts":
        return <td key={key} className="px-2 py-2 text-amber-400 font-mono whitespace-nowrap">{fmtAmt(item.order_discounts, item.currency)}</td>;
      case "shipping":
        return <td key={key} className="px-2 py-2 text-sky-400 font-mono whitespace-nowrap">{fmtAmt(item.shipping_cost, item.currency)}</td>;
      case "taxes":
        return <td key={key} className="px-2 py-2 text-dark-text3 font-mono whitespace-nowrap">{fmtAmt(item.taxes, item.currency)}</td>;
      case "product_id":
        return (
          <td key={key} className="px-2 py-2 font-mono whitespace-nowrap">
            {item.product_id ? (
              <a
                href={`https://admin.shopify.com/store/thedressoutlet/products/${item.product_id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-indigo-400 hover:text-indigo-300 hover:underline inline-flex items-center gap-0.5 text-[11px]"
              >
                {item.product_id}
                <ExternalLink size={9} className="opacity-70 shrink-0" />
              </a>
            ) : "â€”"}
          </td>
        );
      case "email":
        return <td key={key} className="px-2 py-2 text-dark-text2 max-w-44 truncate" title={item.customer_email || ""}>{item.customer_email || "â€”"}</td>;
      default:
        return null;
    }
  };

  const modalHeaders = REDO_RETURN_COLUMNS.filter(column => column.key !== "image").map(column => column.label);
  const modalValue = (item: RedoRawItem, key: RedoReturnColumnKey) => {
    if (key === "discounts") return String(item.order_discounts ?? "");
    if (key === "shipping") return String(item.shipping_cost ?? "");
    if (key === "email") return item.customer_email || "";
    if (key === "image") return item.image_src || "";
    return String(item[key as keyof RedoRawItem] ?? "");
  };
  const rowIds = useMemo(() => {
    const source = data?.items || [];
    const baseKey = (item: RedoRawItem) => item.return_id || item.order_id || `${item.order_number}-${item.sku}`;
    const counts = new Map<string, number>();
    for (const item of source) counts.set(baseKey(item), (counts.get(baseKey(item)) || 0) + 1);
    return new Map(source.map((item, index) => [item, counts.get(baseKey(item)) === 1 ? baseKey(item) : JSON.stringify([baseKey(item), item.sku, index])]));
  }, [data]);
  const rowKey = (item: RedoRawItem) => rowIds.get(item) || item.return_id || item.order_id || `${item.order_number}-${item.sku}`;
  const modalRows = filtered.map(item => ({
    _row_id: rowKey(item),
    ...Object.fromEntries(REDO_RETURN_COLUMNS.filter(column => column.key !== "image").map(column => [column.label, modalValue(item, column.key)])),
  }));

  return (
    <PC.Provider key={`${customizationKey}:${layoutReady}`} panelKey={customizationKey} allowCustom={canCustomize} baseVisibility resizable columnStyles={columnStyles} onColumnStyleChange={(id, patch) => setColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }))}>
    <PageLoadingBoundary skeletonKey="returns" name="Redo Return" tab="redo_return" contentOnly loading={showLoading} error={!!error && !data}>
    <div className={workspacePresentation ? "min-w-0 space-y-4" : "space-y-6"}>
      {/* ── KPI Strip ── */}
      {!hideKpis && <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {kpis.map(k => (
          <div key={k.label} className={`bg-dark-bg2 border border-dark-border ${workspacePresentation ? "rounded-md" : "rounded-xl"} px-4 py-3 flex items-center gap-3`}>
            <div className={`w-9 h-9 ${workspacePresentation ? "rounded-md" : "rounded-lg"} ${k.bg} flex items-center justify-center shrink-0`}>
              <k.icon size={16} className={toneClass(k.color)} />
            </div>
            <div className="min-w-0">
              <div className={`text-base font-bold ${toneClass(k.color)} truncate${workspacePresentation ? " tabular-nums" : ""}`}>{k.value}</div>
              <div className="text-[10px] text-dark-text3 truncate">{k.label}</div>
            </div>
          </div>
        ))}
      </div>}

      {/* ── Data Table Card ── */}
      <div className={`bg-dark-bg2 border border-dark-border ${workspacePresentation ? "rounded-md" : "rounded-xl"} overflow-hidden`}>
        <div className="px-4 py-3 border-b border-dark-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-md bg-indigo-500/15 flex items-center justify-center">
              <RotateCcw size={13} className="text-indigo-400" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-dark-text">{title}</h2>
              {data && (
                <p className="text-[10px] text-dark-text3">
                  {filtered.length} matching records{data.start_date ? ` · ${workspacePresentation ? formatReturnDate(data.start_date) : data.start_date} to ${workspacePresentation ? formatReturnDate(data.end_date) : data.end_date}` : " · All time"}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-end sm:self-center">
            {/* Search stays in this card header: the Orders filter row is full width and would push the info icon below it. */}
            {showSearch && <div className="relative [--page-search-width:200px]"><input
              type="text"
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
              placeholder="Search returns…"
              title="Search by order number, SKU, customer or product"
              aria-label="Search returns"
              className={workspacePresentation ? "min-h-9 w-full rounded-md border border-dark-border bg-dark-bg3 px-3 py-1 text-xs text-dark-text placeholder-dark-text3 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50 sm:w-60" : "pl-3 pr-3 py-1 bg-dark-bg3 border border-dark-border rounded-lg text-xs text-dark-text placeholder-dark-text3 focus:outline-none focus:border-indigo-500 transition w-52"}
            /></div>}
<OrdersToolbar>{showColumns && canManageColumns && <PC.MasterToolbar />}</OrdersToolbar>
            {/* Export CSV: hidden when export is off, not left as a lone disabled button in the header */}
            {canExport && <OrdersActions><button
              onClick={handleExportCSV}
              disabled={!canExport || loading || !filtered.length}
              className={`flex items-center gap-1.5 px-2.5 py-1 bg-dark-bg3 hover:bg-dark-bg3/80 border border-dark-border ${workspacePresentation ? "min-h-9 cursor-pointer rounded-md duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50" : "rounded-lg"} text-xs text-dark-text2 hover:text-dark-text font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed shrink-0`}
              title="Export full CSV"
            >
              <Download size={12} className="text-dark-text3" />
              <span>Export CSV</span>
            </button></OrdersActions>}
            {workspacePresentation && <ReturnInfo label="About return queue values">Missing amounts or currency are shown as $0.00, not verified zero amounts. Missing dates, quantities and other values are shown as —. Known currencies are preserved; no conversion is applied.</ReturnInfo>}
          </div>
        </div>

        {/* Table Content */}
        <div className={fullPageScroll ? "overflow-x-auto custom-scrollbar" : "overflow-auto max-h-[680px] custom-scrollbar"}>
          {error ? (
            <div className="p-6"><ErrorBox message={error} /></div>
          ) : loading && !data ? (
            <div className="p-6"><Skeleton rows={8} /></div>
          ) : !paginated.length ? (
            <div className="p-6"><EmptyBox label={emptyLabel} /></div>
          ) : (
            <>

            <ColorableTable id="RedoReturnTab-1"><table id={tableId} className={`redo-return-table w-full text-xs${workspacePresentation ? " table-fixed border-collapse" : ""}`} style={{ minWidth: `${workspacePresentation ? selectedColumns.reduce((width, column) => width + WORKSPACE_COLUMN_WIDTHS[column.key], renderAction ? 208 : 0) : Math.max(900, visibleColumnCount * 130)}px` }}>
              <thead className="sticky top-0 bg-dark-bg2 z-10">
                <tr className="border-b-2 border-dark-border bg-dark-bg2">
                  <PC.Headers>
                  {REDO_RETURN_COLUMNS.map(col => {
                    const Icon = REDO_RETURN_COLUMN_ICONS[col.key];
                    const sortColumn = "sortKey" in col ? col.sortKey : undefined;
                    return (
                      <th
                        key={col.key}
                        scope={workspacePresentation ? "col" : undefined}
                        aria-sort={workspacePresentation && sortColumn === sortKey ? sortDir === "asc" ? "ascending" : "descending" : undefined}
                        onClick={workspacePresentation ? undefined : () => sortColumn && handleSort(sortColumn)}
                        className={workspacePresentation ? "px-2 py-2.5 whitespace-nowrap text-center" : `px-2 py-2.5 text-left font-semibold text-dark-text3 transition-colors select-none whitespace-nowrap ${sortColumn ? "cursor-pointer hover:text-dark-text" : ""}`}
                      >
                        {workspacePresentation ? sortColumn ? <button type="button" onClick={() => handleSort(sortColumn)} aria-label={`Sort by ${col.label}`} className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm transition-colors duration-150 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50"><span className="min-w-0 truncate" title={col.label}>{col.label}</span><SortIcon k={sortColumn} /></button> : <span className="inline-flex min-w-0 max-w-full items-center gap-1"><Icon size={11} className="shrink-0" aria-hidden /><span className="min-w-0 truncate" title={col.label}>{col.label}</span></span> : <span className="flex items-center gap-1">
                          <Icon size={11} />
                          {col.label}
                          {sortColumn && <SortIcon k={sortColumn} />}
                        </span>}
                      </th>
                    );
                  })}
                  {renderAction && <th scope={workspacePresentation ? "col" : undefined} className={`bg-dark-bg2 px-2 py-2.5 font-semibold text-dark-text3 ${workspacePresentation ? "text-center" : "text-left"}`}>Resolution</th>}
                  </PC.Headers>
                </tr>
              </thead>
              <tbody className="divide-y divide-dark-border/50">
                {paginated.map((item, idx) => (
                  <tr key={`${item.return_id}-${item.sku}-${idx}`} onClick={event => { if (!(event.target as HTMLElement).closest("a,button,input,select,textarea")) setWorkspaceRow(item); }} className={`hover:bg-dark-bg3/50 transition-colors ${canCustomize ? "cursor-pointer" : ""} h-[52px]`}>
                    <PC.Cells rowId={rowKey(item)}>

                    {/* Image */}
                    <td className={cellClass("image", "px-2 py-2 whitespace-nowrap")}>
                      {item.image_src ? (
                        <button
                          type="button"
                          disabled={!canOpenImage} onClick={() => { if (canOpenImage) setPreviewImage({ src: item.image_src!, alt: item.style || item.product_name || "Product image" }); }}
                          className="relative group/image inline-flex h-11 w-9 items-center justify-center rounded-md outline-none focus:ring-2 focus:ring-indigo-400/70"
                          title="Open image"
                        >
                          <img
                            src={item.image_src}
                            alt={item.style || item.product_name || "Product image"}
                            className="h-10 w-8 rounded-md border border-dark-border bg-dark-bg3 object-cover transition group-hover/image:scale-105 group-hover/image:border-indigo-400 group-hover/image:ring-2 group-hover/image:ring-indigo-300/70"
                            loading="lazy"
                          />
                          <div className="pointer-events-none absolute left-full top-0 z-40 ml-2 hidden w-44 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xl group-hover/image:block">
                            <img
                              src={item.image_src}
                              alt={item.style || item.product_name || "Product image preview"}
                              className="max-h-72 w-full rounded-lg object-contain"
                              loading="lazy"
                            />
                          </div>
                        </button>
                      ) : (
                        <span className="text-dark-text3">{workspacePresentation ? "—" : "-"}</span>
                      )}
                    </td>

                    {/* Style */}
                    <td className={cellClass("style", "px-2 py-2 text-dark-text font-semibold whitespace-nowrap")} title={workspacePresentation ? item.style : undefined}>{item.style || (workspacePresentation ? "—" : "-")}</td>

                    {/* Date */}
                    <td className={cellClass("date", "px-2 py-2 text-dark-text2 font-mono whitespace-nowrap")}>{workspacePresentation ? formatReturnDate(item.date) : item.date}</td>

                    {/* Order # */}
                    <td className={cellClass("order_number", "px-2 py-2 font-semibold text-dark-text whitespace-nowrap")} title={workspacePresentation ? item.order_number || item.order_id : undefined}>
                      {(item.order_number || item.order_id) && item.order_url !== null ? (
                        <a
                          href={item.order_url || `https://admin.shopify.com/store/thedressoutlet/orders?query=${encodeURIComponent((item.order_number || item.order_id || "").replace("#", ""))}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={workspacePresentation ? "inline-flex max-w-full items-center gap-1 text-dark-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50" : "text-indigo-400 hover:text-indigo-300 hover:underline inline-flex items-center gap-0.5"}
                        >
                          {workspacePresentation ? <span className="truncate">{item.order_number || item.order_id}</span> : item.order_number || item.order_id}
                          <ExternalLink size={9} className="opacity-70 shrink-0" />
                        </a>
                      ) : <span title={item.order_link_reason}>{item.order_number || item.order_id || "—"}</span>}
                    </td>

                    {/* Product ID link */}
                    <td className={cellClass("product_id", "px-2 py-2 font-mono whitespace-nowrap")} title={workspacePresentation ? item.product_id : undefined}>
                      {item.product_id ? (
                        <a
                          href={`https://admin.shopify.com/store/thedressoutlet/products/${item.product_id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={workspacePresentation ? "inline-flex max-w-full items-center gap-1 text-dark-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50" : "text-indigo-400 hover:text-indigo-300 hover:underline inline-flex items-center gap-0.5 text-[11px]"}
                        >
                          {workspacePresentation ? <span className="truncate">{item.product_id}</span> : item.product_id}
                          <ExternalLink size={9} className="opacity-70 shrink-0" />
                        </a>
                      ) : workspacePresentation ? "—" : "-"}
                    </td>

                    {/* Status */}
                    <td className={cellClass("status", "px-2 py-2 whitespace-nowrap")} title={workspacePresentation ? item.status.replace(/_/g, " ") : undefined}>
                      <span className={`${workspacePresentation ? "inline-block max-w-full truncate rounded-full px-2 py-1 text-[11px]" : "px-2 py-0.5 rounded text-[10px]"} font-semibold ${toneClass(statusColor(item.status))}`}>
                        {item.status.replace(/_/g, " ") || (workspacePresentation ? "—" : "")}
                      </span>
                    </td>


                    {/* Product */}
                    <td className={cellClass("product_name", "px-2 py-2 text-dark-text2 w-72 max-w-72 whitespace-normal break-words leading-snug")} title={item.product_name || ""}>
                      {item.product_id ? (
                        <a
                          href={`https://admin.shopify.com/store/thedressoutlet/products/${item.product_id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={workspacePresentation ? "block truncate text-dark-text2 hover:text-dark-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50" : "line-clamp-3 text-dark-text2 hover:text-indigo-300 hover:underline"}
                          title={item.product_name || ""}
                        >
                          {item.product_name || (workspacePresentation ? "—" : "-")}
                        </a>
                      ) : (
                        <span className={workspacePresentation ? "block truncate" : "line-clamp-3"}>{item.product_name || (workspacePresentation ? "—" : "-")}</span>
                      )}
                    </td>

                    {/* SKU */}
                    <td className={cellClass("sku", "px-2 py-2 text-dark-text font-mono whitespace-nowrap")} title={workspacePresentation ? item.sku : undefined}>{item.sku || "—"}</td>


                    {/* Size */}
                    <td className={cellClass("size", "w-32 max-w-32 px-2 py-2 align-top")} title={workspacePresentation ? item.size : undefined}>
                      <span className={workspacePresentation ? "inline-block max-w-full truncate rounded-md bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2" : "inline-block rounded bg-dark-bg3 px-1.5 py-1 text-[11px] leading-snug text-dark-text3 whitespace-normal break-words"}>
                        {item.size || (workspacePresentation ? "—" : "N/A")}
                      </span>
                    </td>

                    {/* Qty */}
                    <td className={cellClass("quantity", "px-2 py-2 text-dark-text2 font-mono text-center")}>{workspacePresentation ? item.quantity?.toLocaleString("en-US") ?? "—" : item.quantity === null ? "—" : item.quantity ?? 1}</td>

                    {/* Item Price */}
                    <td className={cellClass("price", "px-2 py-2 text-dark-text2 font-mono whitespace-nowrap")}>
                      {workspacePresentation ? formatReturnMoney(item.price, item.currency) : item.price != null && item.price !== "" ? `${item.currency || "USD"}${item.price}` : "—"}
                    </td>

                    {/* Order Total */}
                    <td className={cellClass("order_total", "px-2 py-2 text-emerald-400 font-mono whitespace-nowrap font-semibold")}>
                      {workspacePresentation ? formatReturnMoney(item.order_total, item.currency) : fmtAmt(item.order_total, item.currency)}
                    </td>

                    {/* Reason */}
                    <td className={cellClass("reason", "px-2 py-2 text-dark-text2 max-w-40 truncate")} title={item.reason}>{item.reason || (workspacePresentation ? "—" : "")}</td>

                    {/* Return Type */}
                    <td className={cellClass("return_type", "px-2 py-2 whitespace-nowrap")} title={workspacePresentation ? item.return_type : undefined}>
                      {returnTypeBadge(item.return_type) ?? <span className="text-dark-text3">—</span>}
                    </td>


                    {/* Discounts */}
                    <td className={cellClass("discounts", "px-2 py-2 text-amber-400 font-mono whitespace-nowrap")}>
                      {workspacePresentation ? formatReturnMoney(item.order_discounts, item.currency) : fmtAmt(item.order_discounts, item.currency)}
                    </td>

                    {/* Shipping */}
                    <td className={cellClass("shipping", "px-2 py-2 text-sky-400 font-mono whitespace-nowrap")}>
                      {workspacePresentation ? formatReturnMoney(item.shipping_cost, item.currency) : fmtAmt(item.shipping_cost, item.currency)}
                    </td>

                    {/* Taxes */}
                    <td className={cellClass("taxes", "px-2 py-2 text-dark-text3 font-mono whitespace-nowrap")}>
                      {workspacePresentation ? formatReturnMoney(item.taxes, item.currency) : fmtAmt(item.taxes, item.currency)}
                    </td>


                    {/* Customer Name */}
                    <td className={cellClass("customer_name", "px-2 py-2 text-dark-text2 whitespace-nowrap max-w-36 truncate")} title={item.customer_name || ""}>
                      {item.customer_name && item.customer_name.trim() !== "null null" && item.customer_name.trim()
                        ? item.customer_name
                        : "—"}
                    </td>
                    {/* Customer Email */}
                    <td className={cellClass("email", "px-2 py-2 text-dark-text2 max-w-44 truncate")} title={item.customer_email || ""}>
                      {item.customer_email || "—"}
                    </td>
                    {renderAction && <td className={`bg-dark-bg2 px-2 py-2 ${workspacePresentation ? "text-center" : ""}`}>{renderAction(item)}</td>}
                    </PC.Cells>

                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
            </>
          )}
        </div>

        {/* Pagination Bar */}
        {filtered.length > perPage && (
          <div className="px-4 py-3 border-t border-dark-border flex items-center justify-between text-xs text-dark-text3">
            <div>
              Showing {((page - 1) * perPage) + 1} to {Math.min(page * perPage, filtered.length)} of {filtered.length} items
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page === 1}
                className="tdo-pager-btn"
              >
                Previous
              </button>
              <span className="font-semibold text-dark-text font-mono">
                Page {page} of {totalPages}
              </span>
              <button
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="tdo-pager-btn"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {canOpenImage && previewImage && createPortal(
        <div
          className="fixed inset-0 z-[9999] flex min-h-screen min-w-screen items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Product image preview"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="relative inline-flex max-h-[90vh] max-w-[92vw] items-center justify-center"
            onClick={event => event.stopPropagation()}
          >
            <img
              src={previewImage.src}
              alt={previewImage.alt}
              className="max-h-[90vh] max-w-[92vw] rounded-2xl border border-white/35 bg-white object-contain shadow-2xl"
            />
            <button
              type="button"
              onClick={() => setPreviewImage(null)}
              className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/75 text-white shadow-lg transition hover:bg-black focus:outline-none focus:ring-2 focus:ring-white/70"
              aria-label="Close image preview"
            >
              <X size={18} />
            </button>
          </div>
        </div>,
        document.body
      )}
      {workspaceRow && (() => {
        const rowId = rowKey(workspaceRow);
        const modalRow = modalRows.find(item => item._row_id === rowId);
        return modalRow ? <ReturnsDetailModal id={customizationKey} title={`${title} - ${workspaceRow.order_number || workspaceRow.return_id}`} rowId={rowId} rows={modalRows} headers={modalHeaders} canEdit={canCustomize} onClose={() => setWorkspaceRow(null)} onNavigate={row => { const item = filtered.find(item => rowKey(item) === row._row_id); if (item) setWorkspaceRow(item); }} tools={<PanelRowWorkspaceModal key={rowId} embedded openAddToolOnMount panelKey={customizationKey} rowId={rowId} row={modalRow} rows={modalRows} headers={modalHeaders} canCustomize={canCustomize} contextLabel={title} onClose={() => setWorkspaceRow(null)} />} /> : null;
      })()}
    </div>
    </PageLoadingBoundary>
    </PC.Provider>
  );
}
