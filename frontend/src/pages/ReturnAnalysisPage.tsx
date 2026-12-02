import { PanelTitle } from "../components/products/PanelTitle";
import ColorableTable from "../components/table/ColorableTable";
import { OrdersFilters, OrdersActions, OrdersToolbar } from "../components/orders/OrdersToolbar";
import { SkBlock } from "../components/ui/SkeletonPrimitives";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import PageSkeleton from "../components/ui/PageSkeleton";
import { CONNECTION_SHEETS_ENABLED } from "../lib/connectionSheets";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronLeft, ChevronRight, Download, ExternalLink, Filter, PackageX, Percent, DollarSign, Receipt, RefreshCw, RotateCcw, Search, ShoppingBag, X, UserCheck, Copy, Check, BarChart2, Calendar, FileSpreadsheet, Tag, Info, ZoomIn, CheckCircle2 } from "lucide-react";
import { useCreatePipelineItemMutation } from "../store/driveApi";
import { taskApi, TaskPriority } from "../store/taskTrackerApi";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { PanelRowWorkspaceModal } from "../components/data-workspace/PanelRowWorkspaceModal";

type Row = {
  sheet_row: number;
  vendor: string;
  style_number: string;
  product: string;
  shopify_listing: string;
  sold: number;
  returned: number;
  return_rate: number;
  sales: number;
  refunded: number;
  refunded_percent: number;
  ga4_page_views: number;
  ga4_purchases: number;
  product_conversion: number;
  refunded_orders: number;
  refunded_order_numbers: string;
  fee_kept_orders: number;
  fee_kept_amount: number;
  fee_kept_order_numbers: string;
  gift_card_refund_orders: number;
  gift_card_order_numbers: string;
};

type Payload = {
  headers: string[];
  rows: Row[];
  updated_at: string;
  sheet_name: string;
  source_url?: string;
  ga4_views_label?: string;
};

type SortKey = keyof Pick<
  Row,
  "vendor" | "style_number" | "product" | "sold" | "returned" | "return_rate" | "sales" | "refunded" | "refunded_percent" | "ga4_page_views" | "ga4_purchases" | "product_conversion" | "refunded_orders" | "fee_kept_orders" | "fee_kept_amount" | "gift_card_refund_orders"
>;

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const RETURN_ANALYSIS_SHEET_URL = "https://docs.google.com/spreadsheets/d/1OuRT1i5MgsxXNiJ9WTbAmkWwmhL1hTq8yvya8VPRrvs/edit?gid=0#gid=0";
const styleImageCache = new Map<string, string | null>();

const imageCacheKey = (row: Row) => row.shopify_listing || row.style_number;

async function resolveStyleImage(row: Row): Promise<string | null> {
  const key = imageCacheKey(row);
  if (styleImageCache.has(key)) return styleImageCache.get(key) || null;
  const token = localStorage.getItem("tdo_token");
  const params = new URLSearchParams({
    style_number: row.style_number || "",
    shopify_listing: row.shopify_listing || "",
  });
  try {
    const response = await fetch(`/api/merchandising/returns/style-image?${params.toString()}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const data = response.ok ? await response.json() : null;
    const url = data?.image_url || null;
    styleImageCache.set(key, url);
    return url;
  } catch {
    styleImageCache.set(key, null);
    return null;
  }
}

function StyleThumbnail({ row, canPreview = true }: { row: Row; canPreview?: boolean }) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(() => styleImageCache.get(imageCacheKey(row)) || null);
  const [loading, setLoading] = useState(!styleImageCache.has(imageCacheKey(row)));
  const [preview, setPreview] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => { if (!canPreview) setPreview(null); }, [canPreview]);

  useEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor || styleImageCache.has(imageCacheKey(row))) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        void resolveStyleImage(row).then((url) => {
          setImageUrl(url);
          setLoading(false);
        });
      },
      { rootMargin: "160px" },
    );
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [row.shopify_listing, row.style_number]);

  const showPreview = () => {
    if (!canPreview || !imageUrl || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const width = 176;
    const height = 246;
    const left = rect.right + width + 16 < window.innerWidth ? rect.right + 10 : Math.max(8, rect.left - width - 10);
    const top = Math.min(Math.max(8, rect.top - 88), window.innerHeight - height - 8);
    setPreview({ left, top });
  };

  return (
    <>
      <div
        ref={anchorRef}
        onMouseEnter={showPreview}
        onMouseLeave={() => setPreview(null)}
        className="relative flex h-9 w-8 items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-slate-50 shadow-2xs"
      >
        {<PageLoadingBoundary loading={Boolean(loading)} compact className="!h-full [&>.tdo-loading-content]:!h-full [&>.tdo-loading-content]:items-center [&>.tdo-loading-content]:justify-center" skeleton={<PageSkeleton name="ReturnAnalysis" variant="detail" className="!min-h-0 !h-auto">{(
          <SkBlock width={32} height={36} />
        )}</PageSkeleton>}>{imageUrl ? (
          <img src={imageUrl} alt="" className="h-full w-full object-cover object-top" onError={() => setImageUrl(null)} />
        ) : (
          <ShoppingBag size={13} className="text-slate-300" />
        )}</PageLoadingBoundary>}
      </div>
      {canPreview && preview && imageUrl && (
        <div
          className="pointer-events-none fixed z-[10050] h-[246px] w-44 overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xl"
          style={{ left: preview.left, top: preview.top }}
        >
          <img src={imageUrl} alt={row.product || row.style_number} className="h-full w-full rounded-lg object-cover object-top" />
        </div>
      )}
    </>
  );
}

function Modal({
  title,
  subtitle,
  onClose,
  children,
  maxWidth = "max-w-5xl",
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  const modalRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width?: number; height?: number }>({});
  const [isResizing, setIsResizing] = useState(false);

  const handleMouseDown = (e: React.MouseEvent, corner: "se" | "sw" | "ne" | "nw") => {
    e.preventDefault();
    e.stopPropagation();

    const startX = e.clientX;
    const startY = e.clientY;
    const rect = modalRef.current?.getBoundingClientRect();
    if (!rect) return;

    const startWidth = rect.width;
    const startHeight = rect.height;
    setIsResizing(true);

    const handleMouseMove = (moveEvent: MouseEvent) => {
      let newWidth = startWidth;
      let newHeight = startHeight;

      if (corner.includes("e")) {
        newWidth = startWidth + (moveEvent.clientX - startX);
      } else if (corner.includes("w")) {
        newWidth = startWidth - (moveEvent.clientX - startX);
      }

      if (corner.includes("s")) {
        newHeight = startHeight + (moveEvent.clientY - startY);
      } else if (corner.includes("n")) {
        newHeight = startHeight - (moveEvent.clientY - startY);
      }

      const clampedWidth = Math.min(Math.max(480, newWidth), window.innerWidth - 32);
      const clampedHeight = Math.min(Math.max(300, newHeight), window.innerHeight - 32);

      setSize({ width: clampedWidth, height: clampedHeight });
    };

    const handleMouseUp = () => {
      setIsResizing(false);
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  };

  return (
    <div
      className={`fixed inset-0 z-[10000] flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-md animate-fadeIn ${
        isResizing ? "select-none" : ""
      }`}
      onMouseDown={(e) => {
        if (!isResizing && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        style={{
          width: size.width ? `${size.width}px` : undefined,
          height: size.height ? `${size.height}px` : undefined,
          resize: "both",
        }}
        className={`relative w-full ${maxWidth} min-w-[420px] max-w-[96vw] max-h-[96vh] h-auto rounded-2xl border border-slate-200 bg-white shadow-2xl flex flex-col my-auto transition-shadow duration-200 ${
          isResizing ? "ring-2 ring-indigo-500/40 shadow-indigo-500/20" : ""
        }`}
      >
        <header className="flex items-start justify-between border-b border-slate-100 bg-slate-50/50 px-5 py-3 flex-shrink-0 cursor-default select-none">
          <div>
            <h2 className="text-base font-bold text-slate-900">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
          <button
            aria-label="Close"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors"
          >
            <X size={16} />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-4 text-slate-900">{children}</div>

        {/* Corner Resize Grip Handles */}
        {/* Bottom Right Handle */}
        <div
          title="Drag corner to stretch / resize modal"
          onMouseDown={(e) => handleMouseDown(e, "se")}
          className="absolute bottom-1 right-1 z-30 flex h-6 w-6 items-center justify-center cursor-nwse-resize text-slate-400 hover:text-indigo-600 transition-colors"
        >
          <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 16 16">
            <path d="M14 14H12V12H14V14ZM14 10H12V8H14V10ZM10 14H8V12H10V14ZM14 6H12V4H14V6ZM6 14H4V12H6V14Z" opacity="0.7" />
          </svg>
        </div>

        {/* Bottom Left Handle */}
        <div
          title="Drag corner to stretch / resize modal"
          onMouseDown={(e) => handleMouseDown(e, "sw")}
          className="absolute bottom-1 left-1 z-30 flex h-6 w-6 items-center justify-center cursor-nesw-resize text-slate-400 hover:text-indigo-600 transition-colors"
        >
          <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 16 16">
            <path d="M2 14H4V12H2V14ZM2 10H4V8H2V10ZM6 14H8V12H6V14ZM2 6H4V4H2V6ZM10 14H12V12H10V14Z" opacity="0.7" />
          </svg>
        </div>

        {/* Top Right Handle */}
        <div
          title="Drag corner to stretch / resize modal"
          onMouseDown={(e) => handleMouseDown(e, "ne")}
          className="absolute top-1 right-1 z-30 flex h-6 w-6 items-center justify-center cursor-nesw-resize text-slate-400 hover:text-indigo-600 transition-colors"
        >
          <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 16 16">
            <path d="M14 2H12V4H14V2ZM14 6H12V8H14V6ZM10 2H8V4H10V2ZM14 10H12V12H14V10ZM6 2H4V4H6V2Z" opacity="0.7" />
          </svg>
        </div>

        {/* Top Left Handle */}
        <div
          title="Drag corner to stretch / resize modal"
          onMouseDown={(e) => handleMouseDown(e, "nw")}
          className="absolute top-1 left-1 z-30 flex h-6 w-6 items-center justify-center cursor-nwse-resize text-slate-400 hover:text-indigo-600 transition-colors"
        >
          <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 16 16">
            <path d="M2 2H4V4H2V2ZM2 6H4V8H2V6ZM6 2H8V4H6V2ZM2 10H4V8H6V2ZM2 10H4V12H2V10ZM10 2H12V4H10V2Z" opacity="0.7" />
          </svg>
        </div>
      </section>
    </div>
  );
}

function Skeleton() {
  return <PageSkeleton name="Return analysis" className="!min-h-0 !h-auto">
    <div aria-label="Loading return analysis" className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-20 rounded-xl border border-slate-200 bg-white p-3 shadow-2xs">
            <div className="flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-lg bg-slate-100" />
              <div className="space-y-1">
                <div className="h-2 w-14 rounded bg-slate-100" />
                <div className="h-4 w-20 rounded bg-slate-200" />
              </div>
            </div>
            <div className="mt-2 h-2.5 w-24 rounded bg-slate-100" />
          </div>
        ))}
      </div>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="h-12 bg-slate-50" />
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="flex h-11 items-center gap-5 border-t border-slate-100 px-5">
            <div className="h-3 w-28 rounded bg-slate-100" />
            <div className="h-3 w-20 rounded bg-slate-100" />
            <div className="h-3 flex-1 rounded bg-slate-100" />
            <div className="h-3 w-48 rounded bg-slate-100" />
          </div>
        ))}
      </div>
    </div>
  </PageSkeleton>;
}

export default function ReturnAnalysisPage({
  embedded = false, headerActionsPortalId, canViewDetails = true, canViewImage = true,
  canManageColumns = true, canExport = true, canRefresh = true, canAssign = true, showSearch = true, showFilters = true,
}: {
  embedded?: boolean; headerActionsPortalId?: string;
  canViewDetails?: boolean; canViewImage?: boolean; canManageColumns?: boolean;
  canExport?: boolean; canRefresh?: boolean; canAssign?: boolean; showSearch?: boolean; showFilters?: boolean;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const ga4ViewsLabel = data?.ga4_views_label === "GA4 Item Views" ? "GA4 Item Views" : "GA4 Page Views";
  const viewsMetric = ga4ViewsLabel.replace(/^GA4 /, "");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [requestedView, setActiveView] = useState<"dashboard" | "connection">("dashboard");
  const activeView = CONNECTION_SHEETS_ENABLED ? requestedView : "dashboard";

  const [query, setQuery] = useState("");
  const [vendor, setVendor] = useState("");
  const [highOnly, setHighOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [pageSize, setPageSize] = useState(100);
  const [page, setPage] = useState(1);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "returned", dir: "desc" });

  const [selected, setSelected] = useState<Row | null>(null);
  const [workspaceRow, setWorkspaceRow] = useState<Row | null>(null);
  const [selectedVendor, setSelectedVendor] = useState<string | null>(null);
  const [taskFor, setTaskFor] = useState<Row | null>(null);
  const [menu, setMenu] = useState<number | null>(null);
  const [customizeColumnsOpen, setCustomizeColumnsOpen] = useState(false);
  const permissionRef = useRef({ canRefresh, canAssign, canViewDetails });
  permissionRef.current = { canRefresh, canAssign, canViewDetails };
  useEffect(() => {
    if (!canViewDetails) setSelected(null);
    if (!canViewDetails || !canAssign) setTaskFor(null);
    if (!canManageColumns) setCustomizeColumnsOpen(false);
  }, [canViewDetails, canAssign, canManageColumns]);
  const customizeColumnsRef = useRef<HTMLDivElement>(null);
  const [vendorMenuOpen, setVendorMenuOpen] = useState(false);
  const vendorMenuRef = useRef<HTMLDivElement>(null);
  const [pageSizeOpen, setPageSizeOpen] = useState(false);
  const pageSizeMenuRef = useRef<HTMLDivElement>(null);
  const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>({
    vendor: true,
    style_number: true,
    product: true,
    shopify_listing: true,
    sold: true,
    returned: true,
    return_rate: true,
    sales: true,
    refunded: true,
    refunded_percent: true,
    ga4_page_views: true,
    ga4_purchases: true,
    product_conversion: true,
    refunded_orders: true,
    refunded_order_numbers: true,
    fee_kept_orders: true,
    fee_kept_amount: true,
    fee_kept_order_numbers: true,
    gift_card_refund_orders: true,
    gift_card_order_numbers: true,
  });

  async function load(background = false) {
    if (background && !permissionRef.current.canRefresh) return;
    background ? setRefreshing(true) : setLoading(true);
    setError("");
    try {
      const token = localStorage.getItem("tdo_token");
      const res = await fetch(`/api/merchandising/returns/analysis${background ? "?force=true" : ""}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.detail || "Unable to load vendor and style data.");
      const nextData = await res.json();
      if (!background || permissionRef.current.canRefresh) setData(nextData);
    } catch (e: any) {
      setError(e.message || "Unable to load vendor and style data.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const vendors = useMemo(() => Array.from(new Set((data?.rows || []).map((r) => r.vendor).filter(Boolean))).sort(), [data]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.rows || [])
      .filter(
        (r) =>
          (!q || [r.vendor, r.style_number, r.product].some((v) => v?.toLowerCase().includes(q))) &&
          (!vendor || r.vendor === vendor) &&
          (!highOnly || (r.sold > 0 ? (r.returned / r.sold) * 100 : r.return_rate) >= 20)
      )
      .sort((a, b) => {
        let av: any = a[sort.key];
        let bv: any = b[sort.key];
        if (sort.key === "return_rate") {
          av = a.sold > 0 ? (a.returned / a.sold) * 100 : (a.return_rate || 0);
          bv = b.sold > 0 ? (b.returned / b.sold) * 100 : (b.return_rate || 0);
        } else if (sort.key === "refunded_percent") {
          av = a.sales > 0 ? (a.refunded / a.sales) * 100 : (a.refunded_percent || 0);
          bv = b.sales > 0 ? (b.refunded / b.sales) * 100 : (b.refunded_percent || 0);
        }

        const n = typeof av === "number" ? (av as number) - (bv as number) : String(av || "").localeCompare(String(bv || ""));
        return sort.dir === "asc" ? n : -n;
      });
  }, [data, query, vendor, highOnly, sort]);

  useEffect(() => setPage(1), [query, vendor, highOnly, pageSize]);

  useEffect(() => {
    tableScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [page, pageSize]);

  useEffect(() => {
    if (!pageSizeOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!pageSizeMenuRef.current?.contains(event.target as Node)) setPageSizeOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [pageSizeOpen]);

  useEffect(() => {
    if (!customizeColumnsOpen && !vendorMenuOpen) return;
    const closeOpenMenus = (event: MouseEvent) => {
      const target = event.target as Node;
      if (customizeColumnsOpen && !customizeColumnsRef.current?.contains(target)) setCustomizeColumnsOpen(false);
      if (vendorMenuOpen && !vendorMenuRef.current?.contains(target)) setVendorMenuOpen(false);
    };
    document.addEventListener("mousedown", closeOpenMenus);
    return () => document.removeEventListener("mousedown", closeOpenMenus);
  }, [customizeColumnsOpen, vendorMenuOpen]);

  const totals = useMemo(
    () =>
      rows.reduce(
        (a, r) => ({
          sold: a.sold + (r.sold || 0),
          returned: a.returned + (r.returned || 0),
          sales: a.sales + (r.sales || 0),
          refunded: a.refunded + (r.refunded || 0),
          pageViews: a.pageViews + (r.ga4_page_views || 0),
          purchases: a.purchases + (r.ga4_purchases || 0),
          refundedOrders: a.refundedOrders + (r.refunded_orders || 0),
          feeKept: a.feeKept + (r.fee_kept_amount || 0),
          giftCard: a.giftCard + (r.gift_card_refund_orders || 0),
        }),
        { sold: 0, returned: 0, sales: 0, refunded: 0, pageViews: 0, purchases: 0, refundedOrders: 0, feeKept: 0, giftCard: 0 }
      ),
    [rows]
  );

  const overallReturnRate = totals.sold > 0 ? (totals.returned / totals.sold) * 100 : 0;
  const overallRefundedRate = totals.sales > 0 ? (totals.refunded / totals.sales) * 100 : 0;
  const overallConversionRate = totals.pageViews > 0 ? (totals.purchases / totals.pageViews) * 100 : 0;

  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const shown = rows.slice((page - 1) * pageSize, page * pageSize);
  const vendorRows = selectedVendor ? (data?.rows || []).filter((r) => r.vendor === selectedVendor) : [];

  const changeSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" }));

  const exportCSV = () => {
    if (!canExport || !rows.length) return;
    const headers = ["Vendor", "Style Number", "Product", "Shopify Listing", "Sold", "Returned", "Return Rate %", "Sales", "Refunded", "Refunded %", ga4ViewsLabel, "GA4 Purchases", "Product Conversion %", "Refunded Orders", "Refunded Order #s", "Partial Refund / Fee Kept Orders", "Fee Kept $", "Fee Kept Order #s", "Gift Card/Store Credit Refund Orders", "GC/SC Refund Order #s"];
    const csvRows = rows.map((r) => {
      const returnRate = r.sold > 0 ? (r.returned / r.sold) * 100 : (r.return_rate || 0);
      const refundRate = r.sales > 0 ? (r.refunded / r.sales) * 100 : (r.refunded_percent || 0);
      return [
        `"${(r.vendor || "").replace(/"/g, '""')}"`,
        `"${(r.style_number || "").replace(/"/g, '""')}"`,
        `"${(r.product || "").replace(/"/g, '""')}"`,
        `"${(r.shopify_listing || "").replace(/"/g, '""')}"`,
        r.sold || 0,
        r.returned || 0,
        returnRate.toFixed(1),
        r.sales || 0,
        r.refunded || 0,
        refundRate.toFixed(1),
        r.ga4_page_views || 0, r.ga4_purchases || 0, r.product_conversion || 0,
        r.refunded_orders || 0, `"${(r.refunded_order_numbers || "").replace(/"/g, '""')}"`,
        r.fee_kept_orders || 0, r.fee_kept_amount || 0, `"${(r.fee_kept_order_numbers || "").replace(/"/g, '""')}"`,
        r.gift_card_refund_orders || 0, `"${(r.gift_card_order_numbers || "").replace(/"/g, '""')}"`,
      ];
    });

    const csvContent = [headers.join(","), ...csvRows.map((e) => e.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `vendor_style_performance_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const getReturnRateBadge = (rate: number) => {
    if (rate >= 20) {
      return "bg-rose-50 text-rose-700 border border-rose-200/80";
    }
    if (rate >= 10) {
      return "bg-amber-50 text-amber-700 border border-amber-200/80";
    }
    return "bg-emerald-50 text-emerald-700 border border-emerald-200/80";
  };

  // Generate pagination list
  const getPageNumbers = () => {
    const list: (number | string)[] = [];
    if (pages <= 7) {
      for (let i = 1; i <= pages; i++) list.push(i);
    } else {
      list.push(1);
      if (page > 3) list.push("...");
      const start = Math.max(2, page - 1);
      const end = Math.min(pages - 1, page + 1);
      for (let i = start; i <= end; i++) list.push(i);
      if (page < pages - 2) list.push("...");
      list.push(pages);
    }
    return list;
  };

  // Solid 100% opaque sticky header class
  const thClass = "bg-slate-50 px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wide text-slate-500 select-none whitespace-nowrap border-b border-slate-200 shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
  const workspaceHeaders = ["Vendor", "Style Number", "Product", "Shopify Listing", "Sold", "Returned", "Return Rate", "Sales", "Refunded", "Refunded Percent", ga4ViewsLabel, "GA4 Purchases", "Product Conversion", "Refunded Orders", "Refunded Order Numbers", "Fee Kept Orders", "Fee Kept Amount", "Fee Kept Order Numbers", "Gift Card / Store Credit Orders", "Gift Card Order Numbers"];
  const workspaceRows = (data?.rows || []).map(item => ({
    _row_id: String(item.sheet_row), Vendor: item.vendor || "", "Style Number": item.style_number || "", Product: item.product || "", "Shopify Listing": item.shopify_listing || "",
    Sold: String(item.sold ?? ""), Returned: String(item.returned ?? ""), "Return Rate": String(item.return_rate ?? ""), Sales: String(item.sales ?? ""), Refunded: String(item.refunded ?? ""), "Refunded Percent": String(item.refunded_percent ?? ""),
    [ga4ViewsLabel]: String(item.ga4_page_views ?? ""), "GA4 Purchases": String(item.ga4_purchases ?? ""), "Product Conversion": String(item.product_conversion ?? ""), "Refunded Orders": String(item.refunded_orders ?? ""), "Refunded Order Numbers": item.refunded_order_numbers || "",
    "Fee Kept Orders": String(item.fee_kept_orders ?? ""), "Fee Kept Amount": String(item.fee_kept_amount ?? ""), "Fee Kept Order Numbers": item.fee_kept_order_numbers || "", "Gift Card / Store Credit Orders": String(item.gift_card_refund_orders ?? ""), "Gift Card Order Numbers": item.gift_card_order_numbers || "",
  }));

  const portalTarget = embedded && headerActionsPortalId ? document.getElementById(headerActionsPortalId) : null;
  const embeddedHeaderActions = <div className="flex items-center gap-2.5"><div className="text-right text-[11px] text-dark-text3 font-medium">Last updated: <b className="ml-0.5 font-semibold text-dark-text">{data?.updated_at ? new Date(data.updated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" }) : "—"}</b></div><button aria-busy={Boolean(refreshing)} onClick={() => void load(true)} disabled={!canRefresh || refreshing} className="btn-primary"><RefreshCw size={13} />{Boolean(refreshing) ? "Refreshing…" : "Refresh"}</button></div>;

  return (
    <PC.Provider panelKey="returns.analysis" allowCustom={canManageColumns} baseVisibility resizable>
    <div className={`return-analysis-page h-full w-full min-w-0 overflow-auto bg-[#F8F9FD] font-sans text-slate-900 ${embedded ? "px-0 py-3" : "p-3 sm:p-4 lg:p-5"}`}>
      {portalTarget && createPortal(embeddedHeaderActions, portalTarget)}
      <div className="flex min-h-full w-full min-w-0 flex-col gap-3.5">
        {/* Compact Streamlined Page Header */}
        {!embedded && <header className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <PanelTitle className="text-xl font-bold text-dark-text">
                Vendor &amp; Style Performance
              </PanelTitle>
              <span className="inline-flex items-center gap-1 rounded-full border border-purple-200 bg-purple-50 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-purple-600 shadow-2xs">
                <RotateCcw size={10} className="text-purple-600" />
                MERCHANDISING INTELLIGENCE
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Monitor vendor and style performance across sales, returns and refunds.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <div className="text-right text-[11px] text-slate-400 font-medium">
              Last updated:{" "}
              <b className="font-semibold text-slate-700 ml-0.5">
                {data?.updated_at
                  ? new Date(data.updated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" })
                  : "—"}
              </b>
            </div>
            <button aria-busy={Boolean(refreshing)}
              onClick={() => void load(true)}
              disabled={!canRefresh || refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-60 transition-all cursor-pointer"
            >
              <RefreshCw size={13} />
              
              {Boolean(refreshing) ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </header>}

        {!embedded && <div className="flex shrink-0 items-center gap-1 border-b border-slate-200">
          <button type="button" onClick={() => setActiveView("dashboard")} className={`inline-flex items-center gap-1.5 rounded-t-lg border px-3.5 py-2 text-xs font-bold transition-colors ${activeView === "dashboard" ? "-mb-px border-slate-200 border-b-white bg-white text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
            <BarChart2 size={13}/> Dashboard
          </button>
          {CONNECTION_SHEETS_ENABLED && <button type="button" onClick={() => setActiveView("connection")} className={`inline-flex items-center gap-1.5 rounded-t-lg border px-3.5 py-2 text-xs font-bold transition-colors ${activeView === "connection" ? "-mb-px border-slate-200 border-b-white bg-white text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
            <FileSpreadsheet size={13}/> Connection Sheet
          </button>}
        </div>}

        {!embedded && activeView === "connection" && (
          <section className="flex min-h-0 flex-1 items-start justify-center overflow-auto pt-3">
            <div className="w-full max-w-3xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex items-start justify-between gap-4 border-b border-slate-100 bg-slate-50/60 px-5 py-4">
                <div><h2 className="flex items-center gap-2 text-sm font-extrabold text-slate-900"><FileSpreadsheet size={16} className="text-indigo-600"/>Return Analysis Source</h2><p className="mt-1 text-xs text-slate-500">Open the Google Sheet used by the Vendor &amp; Style Performance dashboard.</p></div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700"><CheckCircle2 size={11}/>Connected</span>
              </div>
              <div className="p-5">
                <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-600"><FileSpreadsheet size={19}/></div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-extrabold text-slate-900">Vendor &amp; Style Performance</p>
                    <p title={RETURN_ANALYSIS_SHEET_URL} className="mt-1 truncate text-[11px] text-slate-500">{RETURN_ANALYSIS_SHEET_URL}</p>
                  </div>
                  <a href={RETURN_ANALYSIS_SHEET_URL} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-indigo-700">Open sheet <ExternalLink size={13}/></a>
                </div>
              </div>
            </div>
          </section>
        )}


        {activeView === "dashboard" && (<PageLoadingBoundary loading={loading} compact className="min-w-0" skeleton={<Skeleton />}>{(loading) ? null : (error ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50/50 p-8 text-center">
            <p className="font-bold text-rose-900">Unable to load vendor and style data.</p>
            <p className="mt-1 text-xs text-rose-600">{error}</p>
            <button
              onClick={() => void load()}
              className="mt-3 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-rose-700"
            >
              Try Again
            </button>
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
            {/* Workbook KPI summary */}
            <section className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-2.5">
              {/* Card 1: TOTAL SOLD */}
              <div className="rounded-xl border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs flex flex-col justify-between hover:shadow-xs hover:border-slate-300 transition-all">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-purple-100/70 text-purple-600">
                    <ShoppingBag size={15} />
                  </div>
                  <div>
                    <p className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">TOTAL REFUNDS</p>
                    <p className="mt-0.5 text-lg xl:text-xl font-black text-slate-900 tabular-nums tracking-tight">
                      {integer.format(totals.refundedOrders)}
                    </p>
                  </div>
                </div>
                <div className="mt-1.5 pt-1 border-t border-slate-100 flex items-center justify-between text-[10px]">
                  <span className="text-slate-400 font-medium">Filtered styles</span>
                  <span className="text-purple-600 font-semibold bg-purple-50 px-1.5 py-0.5 rounded text-[10px]">
                    refunded orders
                  </span>
                </div>
              </div>

              {/* Card 2: RETURNED */}
              <div className="rounded-xl border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs flex flex-col justify-between hover:shadow-xs hover:border-slate-300 transition-all">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-orange-100/80 text-orange-600">
                    <PackageX size={15} />
                  </div>
                  <div>
                    <p className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">TOTAL CONVERSION RATE</p>
                    <p className="mt-0.5 text-lg xl:text-xl font-black text-slate-900 tabular-nums tracking-tight">
                      {overallConversionRate.toFixed(2)}%
                    </p>
                  </div>
                </div>
                <div className="mt-1.5 pt-1 border-t border-slate-100 flex items-center justify-between text-[10px]">
                  <span className="text-slate-400 font-medium">Purchases / {viewsMetric.toLowerCase()}</span>
                  <span className="text-orange-600 font-semibold bg-orange-50 px-1.5 py-0.5 rounded text-[10px]">
                    {integer.format(totals.purchases)} purchases
                  </span>
                </div>
              </div>

              {/* Card 3: RETURN RATE */}
              <div className="rounded-xl border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs flex flex-col justify-between hover:shadow-xs hover:border-slate-300 transition-all">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-pink-100/80 text-pink-600">
                    <Percent size={15} />
                  </div>
                  <div>
                    <p className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">Total {viewsMetric}</p>
                    <p className="mt-0.5 text-lg xl:text-xl font-black text-slate-900 tabular-nums tracking-tight">
                      {integer.format(totals.pageViews)}
                    </p>
                  </div>
                </div>
                <div className="mt-1.5 pt-1 border-t border-slate-100 flex items-center justify-between text-[10px]">
                  <span className="text-slate-400 font-medium">{ga4ViewsLabel}</span>
                  <span className="text-pink-600 font-semibold bg-pink-50 px-1.5 py-0.5 rounded text-[10px]">
                    {integer.format(totals.purchases)} purchases
                  </span>
                </div>
              </div>

              {/* Card 4: TOTAL SALES */}
              <div className="rounded-xl border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs flex flex-col justify-between hover:shadow-xs hover:border-slate-300 transition-all">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-emerald-100/80 text-emerald-600">
                    <DollarSign size={15} />
                  </div>
                  <div>
                    <p className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">TOTAL REFUND COST</p>
                    <p className="mt-0.5 text-lg xl:text-xl font-black text-slate-900 tabular-nums tracking-tight">
                      {money.format(totals.refunded)}
                    </p>
                  </div>
                </div>
                <div className="mt-1.5 pt-1 border-t border-slate-100 flex items-center justify-between text-[10px]">
                  <span className="text-slate-400 font-medium">Avg per style</span>
                  <span className="text-emerald-600 font-semibold bg-emerald-50 px-1.5 py-0.5 rounded text-[10px]">
                    {overallRefundedRate.toFixed(1)}% of sales
                  </span>
                </div>
              </div>

              {/* Card 5: REFUNDED */}
              <div className="rounded-xl border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs flex flex-col justify-between hover:shadow-xs hover:border-slate-300 transition-all">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-amber-100/80 text-amber-600">
                    <Receipt size={15} />
                  </div>
                  <div>
                    <p className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">TOTAL SALES</p>
                    <p className="mt-0.5 text-lg xl:text-xl font-black text-slate-900 tabular-nums tracking-tight">
                      {money.format(totals.sales)}
                    </p>
                  </div>
                </div>
                <div className="mt-1.5 pt-1 border-t border-slate-100 flex items-center justify-between text-[10px]">
                  <span className="text-slate-400 font-medium">% of total sales</span>
                  <span className="text-amber-600 font-semibold bg-amber-50 px-1.5 py-0.5 rounded text-[10px]">
                    {rows.length.toLocaleString()} styles
                  </span>
                </div>
              </div>

              {/* Card 6: REFUNDED % */}
              <div className="rounded-xl border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs flex flex-col justify-between hover:shadow-xs hover:border-slate-300 transition-all">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-blue-100/80 text-blue-600">
                    <Percent size={15} />
                  </div>
                  <div>
                    <p className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">TOTAL UNITS SOLD</p>
                    <p className="mt-0.5 text-lg xl:text-xl font-black text-slate-900 tabular-nums tracking-tight">
                      {integer.format(totals.sold)}
                    </p>
                  </div>
                </div>
                <div className="mt-1.5 pt-1 border-t border-slate-100 flex items-center justify-between text-[10px]">
                  <span className="text-slate-400 font-medium">Across filtered styles</span>
                  <span className="text-blue-600 font-semibold bg-blue-50 px-1.5 py-0.5 rounded text-[10px]">
                    {integer.format(totals.sold)} units
                  </span>
                </div>
              </div>
              {[
                ["UNITS RETURNED", integer.format(totals.returned), `${overallReturnRate.toFixed(1)}% of sold`],
                ["TOTAL FEE KEPT", money.format(totals.feeKept), "Partial refund fees"],
                ["TOTAL GIFT CARD", integer.format(totals.giftCard), "Gift card / store credit orders"],
              ].map(([label, value, detail]) => (
                <div key={label} className="rounded-xl border border-slate-200/80 bg-white px-2.5 py-2 shadow-2xs">
                  <p className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">{label}</p>
                  <p className="mt-0.5 text-lg xl:text-xl font-black text-slate-900 tabular-nums tracking-tight">{value}</p>
                  <p className="mt-1 text-[10px] font-medium text-slate-400">{detail}</p>
                </div>
              ))}
            </section>

            {/* Performance Details Table Section */}
            <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-2xs">
              {/* Header inside table card */}
              <div className="return-analysis-toolbar flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-4 py-3 bg-white">
                <div className="shrink-0">
                  <h2 className="text-sm font-bold text-slate-900">Performance Details</h2>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {rows.length.toLocaleString()} styles across {new Set(rows.map((r) => r.vendor)).size} vendors
                  </p>
                </div>

                <div className="min-w-0 flex-1 basis-80"><OrdersFilters><div className="orders-filter-row flex w-full flex-wrap items-center gap-2">
                  {showSearch && <div className="relative min-w-0 flex-1 basis-56">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search vendor, style or product..."
                      className="h-8 w-full rounded-lg border border-slate-200/90 bg-slate-50/50 pl-9 pr-8 text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 transition-all"
                    />
                    {query && <button onClick={() => setQuery("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"><X size={13}/></button>}
                  </div>}
                  {showFilters && <button
                    onClick={() => setFiltersOpen((v) => !v)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold shadow-2xs transition-all ${filtersOpen || vendor || highOnly ? "border-indigo-300 bg-indigo-50/70 text-indigo-700" : "border-slate-200/90 bg-white text-slate-700 hover:bg-slate-50"}`}
                  >
                    <Filter size={13}/> Filters
                    {(vendor || highOnly) && <span className="flex h-4 w-4 items-center justify-center rounded-full bg-indigo-600 text-[9px] font-extrabold text-white">{Number(!!vendor) + Number(highOnly)}</span>}
                  </button>}
{(query || vendor || highOnly) && <button onClick={() => { setQuery(""); setVendor(""); setHighOnly(false); }} className="inline-flex h-8 shrink-0 items-center rounded-lg border border-slate-200/90 bg-white px-3 text-xs font-semibold text-slate-600 shadow-2xs hover:bg-slate-50 hover:text-indigo-600 transition-all">Clear</button>}
{filtersOpen && (
            <div className="flex flex-wrap items-center gap-2">
              <div ref={vendorMenuRef} className="relative w-full sm:w-64">
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={vendorMenuOpen}
                  onClick={() => setVendorMenuOpen((open) => !open)}
                  className={`flex h-9 w-full items-center justify-between gap-2 rounded-lg border bg-white px-3 text-xs font-semibold shadow-2xs transition-all ${vendorMenuOpen ? "border-indigo-400 text-indigo-700 ring-2 ring-indigo-100" : "border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50"}`}
                >
                  <span className="flex min-w-0 items-center gap-2"><Tag size={13} className="shrink-0 text-indigo-500"/><span className="truncate">{vendor || "All vendors"}</span></span>
                  <ChevronDown size={13} className={`shrink-0 text-slate-400 transition-transform ${vendorMenuOpen ? "rotate-180" : ""}`} />
                </button>
                {vendorMenuOpen && (
                  <div role="listbox" className="absolute left-0 top-full z-40 mt-1.5 w-full overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl animate-fadeIn">
                    <div className="px-2 py-1 text-[9px] font-extrabold uppercase tracking-wider text-slate-400">Filter by vendor</div>
                    <div className="max-h-60 overflow-y-auto pr-0.5">
                      {["", ...vendors].map((value) => (
                        <button
                          key={value || "all"}
                          type="button"
                          role="option"
                          aria-selected={vendor === value}
                          onClick={() => {
                            setVendor(value);
                            setVendorMenuOpen(false);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${vendor === value ? "bg-indigo-50 font-bold text-indigo-700" : "font-medium text-slate-700 hover:bg-slate-50"}`}
                        >
                          <span className="truncate">{value || "All vendors"}</span>
                          {vendor === value && <Check size={13} className="shrink-0 text-indigo-600" />}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={highOnly}
                  onChange={(e) => setHighOnly(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 accent-indigo-600 cursor-pointer"
                />
                Return rate 20% or higher
              </label>
            </div>
          )}
                  <OrdersActions><button disabled={!canExport} onClick={exportCSV} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 transition-all"><Download size={13}/>Export</button></OrdersActions>
                </div></OrdersFilters></div>

                <OrdersToolbar><PC.MasterToolbar native={{ disabled: !canManageColumns, columns: Object.keys(visibleColumns), visibleColumns, onToggleColumn: key => setVisibleColumns(prev => ({ ...prev, [key]: !prev[key] })), onShowAll: () => setVisibleColumns(prev => Object.fromEntries(Object.keys(prev).map(key => [key, true]))) }} /></OrdersToolbar>
              </div>

              {/* Table Container */}
              <div ref={tableScrollRef} className="relative h-[clamp(240px,calc(100dvh-420px),760px)] min-w-0 shrink-0 overflow-auto [scrollbar-gutter:stable]">
                <ColorableTable id="ReturnAnalysisPage-1"><table
                  className="w-full min-w-[3000px] text-xs text-left border-collapse"
                  style={{ tableLayout: "auto" }}
                >
                  <thead className="bg-dark-bg2 sticky top-0 z-20">
                    <tr>
                      <PC.Headers>
                      <th className={`${thClass} w-16 text-center`} aria-label="Product image">
                        Image
                      </th>
                      {visibleColumns.vendor && (
                        <th className={thClass}>
                          <button onClick={() => changeSort("vendor")} className="hover:text-slate-900 cursor-pointer">
                            Vendor
                          </button>
                        </th>
                      )}
                      {visibleColumns.style_number && (
                        <th className={thClass}>
                          <button onClick={() => changeSort("style_number")} className="hover:text-slate-900 cursor-pointer">
                            Style Number
                          </button>
                        </th>
                      )}
                      {visibleColumns.product && (
                        <th className={thClass}>
                          <button onClick={() => changeSort("product")} className="hover:text-slate-900 cursor-pointer">
                            Product
                          </button>
                        </th>
                      )}
                      {visibleColumns.shopify_listing && <th className={thClass}>Shopify Listing</th>}
                      {visibleColumns.sold && (
                        <th className={`${thClass} text-right`}>
                          <button onClick={() => changeSort("sold")} className="hover:text-slate-900 cursor-pointer">
                            Sold
                          </button>
                        </th>
                      )}
                      {visibleColumns.returned && (
                        <th className={`${thClass} text-right`}>
                          <button onClick={() => changeSort("returned")} className="hover:text-slate-900 cursor-pointer">
                            Returned
                          </button>
                        </th>
                      )}
                      {visibleColumns.return_rate && (
                        <th className={`${thClass} text-right`}>
                          <button onClick={() => changeSort("return_rate")} className="hover:text-slate-900 cursor-pointer">
                            Return Rate %
                          </button>
                        </th>
                      )}
                      {visibleColumns.sales && (
                        <th className={`${thClass} text-right`}>
                          <button onClick={() => changeSort("sales")} className="hover:text-slate-900 cursor-pointer">
                            Sales
                          </button>
                        </th>
                      )}
                      {visibleColumns.refunded && (
                        <th className={`${thClass} text-right`}>
                          <button onClick={() => changeSort("refunded")} className="hover:text-slate-900 cursor-pointer">
                            Refunded
                          </button>
                        </th>
                      )}
                      {visibleColumns.refunded_percent && (
                        <th className={`${thClass} text-right`}>
                          <button onClick={() => changeSort("refunded_percent")} className="hover:text-slate-900 cursor-pointer">
                            Refunded %
                          </button>
                        </th>
                      )}
                      {visibleColumns.ga4_page_views && <th className={`${thClass} text-right`}>{ga4ViewsLabel}</th>}
                      {visibleColumns.ga4_purchases && <th className={`${thClass} text-right`}>GA4 Purchases</th>}
                      {visibleColumns.product_conversion && <th className={`${thClass} text-right`}>Product Conversion %</th>}
                      {visibleColumns.refunded_orders && <th className={`${thClass} text-right`}>Refunded Orders</th>}
                      {visibleColumns.refunded_order_numbers && <th className={thClass}>Refunded Order #s</th>}
                      {visibleColumns.fee_kept_orders && <th className={`${thClass} text-right`}>Fee Kept Orders</th>}
                      {visibleColumns.fee_kept_amount && <th className={`${thClass} text-right`}>Fee Kept $</th>}
                      {visibleColumns.fee_kept_order_numbers && <th className={thClass}>Fee Kept Order #s</th>}
                      {visibleColumns.gift_card_refund_orders && <th className={`${thClass} text-right`}>Gift Card / Store Credit Orders</th>}
                      {visibleColumns.gift_card_order_numbers && <th className={thClass}>GC/SC Refund Order #s</th>}
                      </PC.Headers>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dark-border/50 bg-white">
                    {shown.map((r) => {
                      const returnRate = r.sold > 0 ? (r.returned / r.sold) * 100 : (r.return_rate || 0);
                      const refundRate = r.sales > 0 ? (r.refunded / r.sales) * 100 : (r.refunded_percent || 0);

                      return (
                        <tr key={r.sheet_row} onClick={event => { if (canManageColumns && !(event.target as HTMLElement).closest("a,button,input,select,textarea")) setWorkspaceRow(r); }} className={`hover:bg-dark-bg3/50 transition-colors group ${canManageColumns ? "cursor-pointer" : ""} h-10`}>
                          <PC.Cells rowId={r.sheet_row}>
                          <td className="w-16 px-2 py-2">
                            <StyleThumbnail canPreview={canViewImage} row={r} />
                          </td>
                          {visibleColumns.vendor && (
                            <td className="px-2 py-2 whitespace-nowrap">
                              <div className="flex items-center justify-center gap-1.5 font-semibold text-slate-800 text-xs">
                                <span className="h-1.5 w-1.5 rounded-[999px] bg-slate-400 flex-shrink-0" />
                                <span>{r.vendor || "—"}</span>
                              </div>
                            </td>
                          )}

                          {visibleColumns.style_number && (
                            <td className="px-2 py-2 whitespace-nowrap">
                              <button
                                disabled={!canViewDetails} onClick={() => { if (canViewDetails) setSelected(r); }}
                                className="font-bold text-indigo-600 hover:text-indigo-800 hover:underline text-xs"
                              >
                                {r.style_number || "—"}
                              </button>
                            </td>
                          )}

                          {visibleColumns.product && (
                            <td className="max-w-[280px] px-2 py-2">
                              <div title={r.product} className="truncate font-medium text-slate-700 text-xs">
                                {r.product || "—"}
                              </div>
                            </td>
                          )}

                          {visibleColumns.shopify_listing && (
                            <td className="px-2 py-2 whitespace-nowrap">
                              {r.shopify_listing ? (
                                <a
                                  href={r.shopify_listing}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-bold text-white shadow-2xs hover:bg-indigo-700"
                                >
                                  View on Shopify <ExternalLink size={11} />
                                </a>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                          )}

                          {visibleColumns.sold && (
                            <td className="px-2 py-2 text-right font-medium text-slate-700 tabular-nums text-xs whitespace-nowrap">
                              {integer.format(r.sold || 0)}
                            </td>
                          )}

                          {visibleColumns.returned && (
                            <td className="px-2 py-2 text-right font-medium text-slate-700 tabular-nums text-xs whitespace-nowrap">
                              {integer.format(r.returned || 0)}
                            </td>
                          )}

                          {visibleColumns.return_rate && (
                            <td className="px-2 py-2 text-right whitespace-nowrap">
                              <span
                                className={`inline-block rounded-md px-1.5 py-0.5 text-xs font-bold tabular-nums ${getReturnRateBadge(
                                  returnRate
                                )}`}
                              >
                                {returnRate.toFixed(1)}%
                              </span>
                            </td>
                          )}

                          {visibleColumns.sales && (
                            <td className="px-2 py-2 text-right font-bold text-slate-900 tabular-nums text-xs whitespace-nowrap">
                              {money.format(r.sales || 0)}
                            </td>
                          )}

                          {visibleColumns.refunded && (
                            <td className="px-2 py-2 text-right font-medium text-slate-700 tabular-nums text-xs whitespace-nowrap">
                              {money.format(r.refunded || 0)}
                            </td>
                          )}

                          {visibleColumns.refunded_percent && (
                            <td className="px-2 py-2 text-right font-bold text-slate-800 tabular-nums text-xs whitespace-nowrap">
                              {refundRate.toFixed(1)}%
                            </td>
                          )}
                          {visibleColumns.ga4_page_views && <td className="px-2 py-2 text-right tabular-nums">{integer.format(r.ga4_page_views || 0)}</td>}
                          {visibleColumns.ga4_purchases && <td className="px-2 py-2 text-right tabular-nums">{integer.format(r.ga4_purchases || 0)}</td>}
                          {visibleColumns.product_conversion && <td className="px-2 py-2 text-right font-semibold tabular-nums">{(r.product_conversion || 0).toFixed(2)}%</td>}
                          {visibleColumns.refunded_orders && <td className="px-2 py-2 text-right tabular-nums">{integer.format(r.refunded_orders || 0)}</td>}
                          {visibleColumns.refunded_order_numbers && (
                            <td className="px-2 py-2 whitespace-nowrap">
                              {r.refunded_order_numbers ? (() => {
                                const orders = r.refunded_order_numbers.split(",").map((order) => order.trim()).filter(Boolean);
                                return (
                                  <button type="button" disabled={!canViewDetails} onClick={() => { if (canViewDetails) setSelected(r); }} className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold text-indigo-600 hover:text-indigo-800 hover:underline">
                                    {orders[0]}
                                    {orders.length > 1 && <span className="rounded-full bg-indigo-50 px-1.5 py-0.5 font-sans text-[9px] font-bold text-indigo-700">+{orders.length - 1} more</span>}
                                  </button>
                                );
                              })() : <span className="text-slate-400">—</span>}
                            </td>
                          )}
                          {visibleColumns.fee_kept_orders && <td className="px-2 py-2 text-right tabular-nums">{integer.format(r.fee_kept_orders || 0)}</td>}
                          {visibleColumns.fee_kept_amount && <td className="px-2 py-2 text-right tabular-nums">{money.format(r.fee_kept_amount || 0)}</td>}
                          {visibleColumns.fee_kept_order_numbers && (
                            <td className="px-2 py-2 whitespace-nowrap">
                              {r.fee_kept_order_numbers ? (() => {
                                const orders = r.fee_kept_order_numbers.split(",").map((order) => order.trim()).filter(Boolean);
                                return (
                                  <button type="button" disabled={!canViewDetails} onClick={() => { if (canViewDetails) setSelected(r); }} className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold text-indigo-600 hover:text-indigo-800 hover:underline">
                                    {orders[0]}
                                    {orders.length > 1 && <span className="rounded-full bg-indigo-50 px-1.5 py-0.5 font-sans text-[9px] font-bold text-indigo-700">+{orders.length - 1} more</span>}
                                  </button>
                                );
                              })() : <span className="text-slate-400">—</span>}
                            </td>
                          )}
                          {visibleColumns.gift_card_refund_orders && <td className="px-2 py-2 text-right tabular-nums">{integer.format(r.gift_card_refund_orders || 0)}</td>}
                          {visibleColumns.gift_card_order_numbers && <td className="max-w-[220px] px-2 py-2"><span className="block truncate" title={r.gift_card_order_numbers}>{r.gift_card_order_numbers || "—"}</span></td>}
                          </PC.Cells>
                        </tr>
                      );
                    })}
                  </tbody>
                </table></ColorableTable>

                {!shown.length && (
                  <div className="p-12 text-center text-sm font-medium text-slate-400">
                    No vendor or style data available matching your search criteria.
                  </div>
                )}
              </div>

              {/* Table Footer / Pagination */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-200/80 px-4 py-3 bg-white text-xs text-slate-500">
                <div>
                  Showing <span className="font-semibold text-slate-800">{(page - 1) * pageSize + 1}</span> to{" "}
                  <span className="font-semibold text-slate-800">{Math.min(page * pageSize, rows.length)}</span> of{" "}
                  <span className="font-semibold text-slate-800">{rows.length.toLocaleString()}</span> styles
                </div>

                <div className="flex items-center gap-2.5">
                  <div ref={pageSizeMenuRef} className="relative">
                    <button
                      type="button"
                      aria-haspopup="listbox"
                      aria-expanded={pageSizeOpen}
                      onClick={() => setPageSizeOpen((open) => !open)}
                      className={`inline-flex h-8 min-w-[112px] items-center justify-between gap-2 rounded-lg border bg-white px-2.5 text-xs font-bold shadow-2xs transition-all ${pageSizeOpen ? "border-indigo-400 text-indigo-700 ring-2 ring-indigo-100" : "border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50"}`}
                    >
                      <span className="inline-flex items-center gap-1.5"><span className="text-slate-400 font-medium">Rows</span>{pageSize}</span>
                      <ChevronDown size={12} className={`text-slate-400 transition-transform ${pageSizeOpen ? "rotate-180" : ""}`} />
                    </button>
                    {pageSizeOpen && (
                      <div role="listbox" className="absolute bottom-full right-0 z-40 mb-1.5 w-36 overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl animate-fadeIn">
                        <div className="px-2 py-1 text-[9px] font-extrabold uppercase tracking-wider text-slate-400">Rows per page</div>
                        {[100, 300, 500, 700].map((size) => (
                          <button
                            key={size}
                            type="button"
                            role="option"
                            aria-selected={pageSize === size}
                            onClick={() => {
                              setPageSize(size);
                              setPage(1);
                              setPageSizeOpen(false);
                            }}
                            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-semibold transition-colors ${pageSize === size ? "bg-indigo-50 text-indigo-700" : "text-slate-700 hover:bg-slate-50"}`}
                          >
                            <span>{size} / page</span>
                            {pageSize === size && <Check size={13} className="text-indigo-600" />}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      disabled={page === 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="tdo-pager-btn"
                    >
                      <ChevronLeft size={14} />
                    </button>

                    {getPageNumbers().map((n, idx) =>
                      typeof n === "number" ? (
                        <button
                          key={idx}
                          onClick={() => setPage(n)}
                          className={`flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold transition-all cursor-pointer ${page === n
                              ? "bg-indigo-600 text-white shadow-xs"
                              : "border border-slate-200 bg-white text-slate-700 shadow-2xs hover:bg-slate-50"
                            }`}
                        >
                          {n}
                        </button>
                      ) : (
                        <span key={idx} className="px-1 text-slate-400 text-xs">
                          ...
                        </span>
                      )
                    )}

                    <button
                      disabled={page === pages}
                      onClick={() => setPage((p) => Math.min(pages, p + 1))}
                      className="tdo-pager-btn"
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        ))}</PageLoadingBoundary>)}
      </div>

      {/* Modals */}
      {canViewDetails && selected && (
        <StyleModal
          row={selected}
          canAssign={canAssign}
          canViewImage={canViewImage}
          onClose={() => setSelected(null)}
          onAssign={() => {
            if (!permissionRef.current.canAssign || !permissionRef.current.canViewDetails) return;
            setTaskFor(selected);
            setSelected(null);
          }}
        />
      )}
      {canViewDetails && canAssign && taskFor && <AssignTaskModal canAssign={canAssign} row={taskFor} onClose={() => setTaskFor(null)} />}
      {workspaceRow && (() => {
        const rowId = String(workspaceRow.sheet_row);
        const modalRow = workspaceRows.find(item => item._row_id === rowId);
        return modalRow ? <PanelRowWorkspaceModal panelKey="returns.analysis" rowId={rowId} row={modalRow} rows={workspaceRows} headers={workspaceHeaders} canCustomize={canManageColumns} contextLabel="Return Analysis" onClose={() => setWorkspaceRow(null)} /> : null;
      })()}
    </div>
    </PC.Provider>
  );
}

function StyleModal({ row, onClose, onAssign, canAssign = true, canViewImage = true }: { row: Row; onClose: () => void; onAssign: () => void; canAssign?: boolean; canViewImage?: boolean }) {
  const imageAccessRef = useRef(canViewImage);
  imageAccessRef.current = canViewImage;
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const returnRate = row.sold > 0 ? (row.returned / row.sold) * 100 : (row.return_rate || 0);
  const refundRate = row.sales > 0 ? (row.refunded / row.sales) * 100 : (row.refunded_percent || 0);
  const netSales = Math.max(0, (row.sales || 0) - (row.refunded || 0));
  const avgOrderValue = row.sold > 0 ? (row.sales || 0) / row.sold : 0;

  const [copied, setCopied] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [loadingImage, setLoadingImage] = useState(true);

  // Fetch product image from Shopify listing / backend
  useEffect(() => {
    let cancelled = false;
    setLoadingImage(true);

    const token = localStorage.getItem("tdo_token");
    const params = new URLSearchParams({
      style_number: row.style_number || "",
      shopify_listing: row.shopify_listing || "",
    });

    fetch(`/api/merchandising/returns/style-image?${params.toString()}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled) {
          if (data?.image_url) {
            setImageUrl(data.image_url);
          } else if (row.shopify_listing && row.shopify_listing.startsWith("http")) {
            const cleanUrl = row.shopify_listing.split("?")[0].replace(/\/$/, "");
            fetch(`${cleanUrl}.json`)
              .then((r) => r.json())
              .then((d) => {
                const src = d?.product?.images?.[0]?.src || d?.product?.image?.src;
                if (src && !cancelled) setImageUrl(src);
              })
              .catch(() => { });
          }
        }
      })
      .catch((err) => console.warn("Failed to fetch style image:", err))
      .finally(() => {
        if (!cancelled) setLoadingImage(false);
      });

    return () => {
      cancelled = true;
    };
  }, [row.style_number, row.shopify_listing]);

  const copyStyleNumber = () => {
    if (row.style_number) {
      navigator.clipboard.writeText(row.style_number);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <Modal title="Style Details" maxWidth="max-w-3xl" onClose={onClose}>
      <div className="space-y-3.5 min-w-0">
        {/* Top Grid: Product Header Left + Performance Summary Right */}
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5 items-stretch min-w-0">
          {/* Left Column: Product Image & Meta (5 cols) */}
          <div className="sm:col-span-5 flex items-start gap-3 rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 shadow-2xs min-w-0 overflow-hidden">
            {/* Product Image */}
            <div className="relative aspect-[3/4] h-[165px] w-[120px] flex-shrink-0 rounded-xl border border-slate-200/90 bg-slate-100 overflow-hidden flex items-center justify-center group shadow-2xs">
              {<PageLoadingBoundary loading={Boolean(loadingImage)} compact className="!h-full [&>.tdo-loading-content]:!h-full [&>.tdo-loading-content]:items-center [&>.tdo-loading-content]:justify-center" skeleton={<PageSkeleton name="data" variant="detail" className="!min-h-0 !h-auto"><SkBlock width={120} height={165} /></PageSkeleton>}>{(loadingImage) ? null : (imageUrl ? (
                <img
                  src={imageUrl}
                  alt={row.product || row.style_number}
                  className="h-full w-full object-cover object-top rounded-xl transition-transform duration-300 group-hover:scale-105"
                  onError={() => setImageUrl(null)}
                />
              ) : (
                <div className="flex flex-col items-center gap-1 text-slate-400 p-2 text-center">
                  <ShoppingBag size={18} className="text-purple-600" />
                  <span className="text-[10px] font-bold text-slate-600 truncate max-w-full">{row.vendor}</span>
                </div>
              ))}</PageLoadingBoundary>}

              {/* Magnifying Glass badge */}
              {canViewImage && (
              <div
                title="View image full size"
                onClick={() => {
                  if (mountedRef.current && imageAccessRef.current && imageUrl) window.open(imageUrl, "_blank");
                }}
                className="absolute bottom-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-lg border border-slate-200/90 bg-white/90 shadow-2xs backdrop-blur-xs text-slate-600 hover:bg-white hover:text-slate-900 transition-all cursor-pointer z-10"
              >
                <ZoomIn size={11} />
              </div>
              )}
            </div>

            {/* Product Meta Details */}
            <div className="flex-1 min-w-0 flex flex-col justify-between self-stretch py-0.5 space-y-1.5 overflow-hidden">
              <div className="flex items-start justify-between gap-1.5 min-w-0">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 flex-shrink-0">STYLE</span>
                    <span className="text-sm font-extrabold text-indigo-700 tracking-tight truncate">{row.style_number || "—"}</span>
                    <button
                      onClick={copyStyleNumber}
                      title="Copy Style Number"
                      className="p-0.5 rounded text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 transition-colors flex-shrink-0"
                    >
                      {copied ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                    </button>
                  </div>
                  <div className="flex items-center gap-1 mt-0.5 text-xs font-bold text-indigo-600 min-w-0">
                    <span className="h-1.5 w-1.5 rounded-full bg-indigo-600 inline-block flex-shrink-0" />
                    <span className="truncate">{row.vendor || "—"}</span>
                  </div>
                </div>

                <button
                  disabled={!canAssign} onClick={() => { if (canAssign) onAssign(); }}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs hover:bg-indigo-700 active:bg-indigo-800 transition-all cursor-pointer flex-shrink-0 whitespace-nowrap"
                >
                  <Calendar size={11} />
                  Assign
                </button>
              </div>

              <div className="min-w-0">
                <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 block">PRODUCT</span>
                <p className="text-xs font-extrabold text-slate-900 leading-snug line-clamp-2" title={row.product}>{row.product || "—"}</p>
              </div>

              <div className="min-w-0">
                {row.shopify_listing ? (
                  <a
                    href={row.shopify_listing}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-[10px] font-bold text-indigo-700 hover:bg-indigo-100 border border-indigo-200/60 transition-colors whitespace-nowrap"
                  >
                    View on Shopify <ExternalLink size={10} />
                  </a>
                ) : (
                  <span className="text-slate-400 text-[10px]">—</span>
                )}
              </div>
            </div>
          </div>

          {/* Right Column: Performance Summary 8 KPIs Grid (7 cols) */}
          <div className="sm:col-span-7 flex flex-col justify-between rounded-xl border border-slate-200/80 bg-white p-3 shadow-2xs min-w-0 overflow-hidden">
            <div className="flex items-center justify-between mb-2 pb-1 border-b border-slate-100 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <div className="flex h-5 w-5 items-center justify-center rounded-md bg-purple-100/70 text-purple-600 flex-shrink-0">
                  <BarChart2 size={12} />
                </div>
                <h3 className="text-xs font-bold text-slate-900 truncate">Performance Summary</h3>
              </div>
              <span className="text-[9px] text-slate-400 flex-shrink-0">Selected data</span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 min-w-0">
              {/* SOLD */}
              <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-2 min-w-0 overflow-hidden">
                <p className="text-[9px] font-extrabold uppercase text-slate-400 truncate">SOLD</p>
                <p className="text-xs font-black text-slate-900 tabular-nums truncate">{integer.format(row.sold || 0)} <span className="text-[9px] font-normal text-slate-400">units</span></p>
              </div>

              {/* RETURNED */}
              <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-2 min-w-0 overflow-hidden">
                <p className="text-[9px] font-extrabold uppercase text-slate-400 truncate">RETURNED</p>
                <p className="text-xs font-black text-slate-900 tabular-nums truncate">{integer.format(row.returned || 0)} <span className="text-[9px] font-normal text-slate-400">units</span></p>
              </div>

              {/* RETURN RATE */}
              <div className="rounded-lg border border-emerald-100 bg-emerald-50/30 p-2 min-w-0 overflow-hidden">
                <p className="text-[9px] font-extrabold uppercase text-emerald-600 truncate">RETURN RATE</p>
                <p className="text-xs font-black text-emerald-600 tabular-nums truncate">{returnRate.toFixed(1)}%</p>
              </div>

              {/* SALES */}
              <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-2 min-w-0 overflow-hidden">
                <p className="text-[9px] font-extrabold uppercase text-slate-400 truncate">SALES</p>
                <p className="text-xs font-black text-slate-900 tabular-nums truncate">{money.format(row.sales || 0)}</p>
              </div>

              {/* REFUNDED */}
              <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-2 min-w-0 overflow-hidden">
                <p className="text-[9px] font-extrabold uppercase text-slate-400 truncate">REFUNDED</p>
                <p className="text-xs font-black text-slate-900 tabular-nums truncate">{money.format(row.refunded || 0)}</p>
              </div>

              {/* REFUNDED % */}
              <div className="rounded-lg border border-purple-100 bg-purple-50/30 p-2 min-w-0 overflow-hidden">
                <p className="text-[9px] font-extrabold uppercase text-purple-600 truncate">REFUNDED %</p>
                <p className="text-xs font-black text-indigo-700 tabular-nums truncate">{refundRate.toFixed(1)}%</p>
              </div>

              {/* NET SALES */}
              <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-2 min-w-0 overflow-hidden">
                <p className="text-[9px] font-extrabold uppercase text-slate-400 truncate">NET SALES</p>
                <p className="text-xs font-black text-slate-900 tabular-nums truncate">{money.format(netSales)}</p>
              </div>

              {/* AVG ORDER VALUE */}
              <div className="rounded-lg border border-slate-100 bg-slate-50/50 p-2 min-w-0 overflow-hidden">
                <p className="text-[9px] font-extrabold uppercase text-slate-400 truncate">AVG ORDER</p>
                <p className="text-xs font-black text-slate-900 tabular-nums truncate">{money.format(avgOrderValue)}</p>
              </div>
            </div>
          </div>
        </div>

        {/* Per-item Workbook Details Section */}
        <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2.5 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <FileSpreadsheet size={13} className="text-indigo-600 flex-shrink-0" />
            <h3 className="text-xs font-bold text-slate-900 truncate">Per-item workbook details</h3>
          </div>

          {/* 7 Metric Cards Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-1.5 min-w-0">
            {[
              ["GA4 Views", integer.format(row.ga4_page_views || 0)],
              ["GA4 Purchases", integer.format(row.ga4_purchases || 0)],
              ["Product Conv.", `${(row.product_conversion || 0).toFixed(2)}%`],
              ["Refunded Ords", integer.format(row.refunded_orders || 0)],
              ["Fee Kept Ords", integer.format(row.fee_kept_orders || 0)],
              ["Fee Kept $", money.format(row.fee_kept_amount || 0)],
              ["GC / SC Ords", integer.format(row.gift_card_refund_orders || 0)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-slate-200/80 bg-white px-2 py-1.5 text-center overflow-hidden">
                <p className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 truncate">{label}</p>
                <p className="text-xs font-black text-slate-900 tabular-nums mt-0.5 truncate">{value}</p>
              </div>
            ))}
          </div>

          {/* 3 Order # Lists Side by Side */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 min-w-0">
            {[
              ["Refunded Order #s", row.refunded_order_numbers],
              ["Fee Kept Order #s", row.fee_kept_order_numbers],
              ["GC/SC Refund Order #s", row.gift_card_order_numbers],
            ].map(([label, value]) => {
              const orders = String(value || "").split(",").map((order) => order.trim()).filter(Boolean);
              return (
                <div key={label} className="flex min-h-[110px] flex-col rounded-xl border border-slate-200 bg-white p-2.5 shadow-2xs min-w-0 overflow-hidden">
                  <div className="flex items-center justify-between gap-1 border-b border-slate-100 pb-1.5 min-w-0">
                    <p className="text-[9px] font-extrabold uppercase tracking-wider text-slate-500 truncate">{label}</p>
                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[9px] font-bold tabular-nums text-indigo-700 flex-shrink-0">
                      {orders.length}
                    </span>
                  </div>
                  {orders.length ? (
                    <div className="mt-1.5 flex max-h-60 flex-wrap content-start gap-1.5 overflow-y-auto pr-0.5 min-w-0">
                      {orders.map((order, index) => (
                        <span key={`${order}-${index}`} className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[10px] font-bold text-slate-700 whitespace-nowrap">
                          {order}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="flex flex-1 items-center justify-center py-3 text-[10px] font-medium text-slate-400">No orders</div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Footer & Notice Bar Inline */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-2 pt-1 border-t border-slate-100 min-w-0">
          <div className="flex items-center gap-1 text-[10px] text-purple-700 font-medium bg-purple-50/70 border border-purple-100 px-2.5 py-1 rounded-md min-w-0 overflow-hidden">
            <Info size={11} className="text-purple-600 flex-shrink-0" />
            <span className="truncate">Return Rate and Refunded % are calculated from source sheet.</span>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-4 py-1 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 transition-colors cursor-pointer self-end sm:self-auto flex-shrink-0"
          >
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}

function CustomAssigneeSelect({
  users,
  value,
  onChange,
  loading,
}: {
  users: Array<{ id: number; name: string; email?: string; role?: string }>;
  value: string;
  onChange: (name: string) => void;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  const selectedUser = useMemo(() => users.find((u) => u.name === value), [users, value]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) => u.name.toLowerCase().includes(q) || u.role?.toLowerCase().includes(q));
  }, [users, search]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div ref={containerRef} className="relative mt-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 rounded-xl border border-slate-200/90 bg-white py-2 px-3 text-xs font-semibold text-slate-800 shadow-2xs hover:border-indigo-300 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none transition-all cursor-pointer"
      >
        <div className="flex items-center gap-2 truncate">
          <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-700 font-extrabold text-[10px]">
            {selectedUser ? selectedUser.name.charAt(0).toUpperCase() : "?"}
          </span>
          <span className="truncate">{selectedUser ? selectedUser.name : loading ? "Loading team users…" : "Unassigned"}</span>
          {selectedUser?.role && (
            <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[9px] font-bold text-indigo-600 border border-indigo-100">
              {selectedUser.role}
            </span>
          )}
        </div>
        <ChevronDown size={13} className={`text-slate-400 transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl animate-fadeIn">
          <div className="relative mb-1">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={12} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search user or role..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1 pl-8 pr-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-indigo-500 focus:outline-none"
              onClick={(e) => e.stopPropagation()}
            />
          </div>

          <div className="max-h-40 overflow-auto space-y-0.5">
            <button
              type="button"
              onClick={() => {
                onChange("");
                setOpen(false);
                setSearch("");
              }}
              className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${!value ? "bg-indigo-50 text-indigo-700 font-bold" : "text-slate-700 hover:bg-slate-50"
                }`}
            >
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-100 text-slate-500 text-[10px]">
                  ?
                </span>
                <span>Unassigned</span>
              </div>
              {!value && <Check size={13} className="text-indigo-600" />}
            </button>

            {filtered.map((u) => {
              const isSelected = u.name === value;
              return (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    onChange(u.name);
                    setOpen(false);
                    setSearch("");
                  }}
                  className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${isSelected ? "bg-indigo-50 text-indigo-700 font-bold" : "text-slate-700 hover:bg-slate-50"
                    }`}
                >
                  <div className="flex items-center gap-2 truncate">
                    <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-700 font-extrabold text-[10px]">
                      {u.name.charAt(0).toUpperCase()}
                    </span>
                    <span className="truncate">{u.name}</span>
                    {u.role && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold text-slate-500">
                        {u.role}
                      </span>
                    )}
                  </div>
                  {isSelected && <Check size={13} className="text-indigo-600 flex-shrink-0" />}
                </button>
              );
            })}

            {filtered.length === 0 && (
              <div className="p-3 text-center text-xs text-slate-400">No users found</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function AssignTaskModal({ row, onClose, canAssign = true }: { row: Row; onClose: () => void; canAssign?: boolean }) {
  const allowedRef = useRef(canAssign);
  allowedRef.current = canAssign;
  useEffect(() => () => { allowedRef.current = false; }, []);
  const [createPipelineItem] = useCreatePipelineItemMutation();
  const [savingTracker, setSavingTracker] = useState(false);
  const [metaUsers, setMetaUsers] = useState<Array<{ id: number; name: string; email?: string; role?: string; department_id?: number | null }>>([]);

  const returnRate = row.sold > 0 ? (row.returned / row.sold) * 100 : (row.return_rate || 0);
  const refundRate = row.sales > 0 ? (row.refunded / row.sales) * 100 : (row.refunded_percent || 0);

  // Fetch real users from Task Tracker backend API
  useEffect(() => {
    let cancelled = false;
    taskApi
      .meta()
      .then((meta) => {
        if (!cancelled && meta?.assignees) {
          setMetaUsers(meta.assignees.map((u) => ({ id: u.id, name: u.name, email: u.email || undefined, role: u.role, department_id: u.department_id })));
        }
      })
      .catch((err) => console.warn("Could not fetch Task Tracker directory users", err));
    return () => {
      cancelled = true;
    };
  }, []);

  // Directory users list
  const allUsers = useMemo(() => {
    const map = new Map<string, { id: number; name: string; email?: string; role?: string; department_id?: number | null }>();
    metaUsers.forEach((u) => {
      if (u.name) map.set(u.name.toLowerCase().trim(), { id: u.id, name: u.name, email: u.email, role: u.role, department_id: u.department_id });
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [metaUsers]);

  const [description, setDescription] = useState(`Review return performance for ${row.vendor} style ${row.style_number}`);
  const [assignedName, setAssignedName] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("Medium");
  const [due, setDue] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  });

  const [customNote, setCustomNote] = useState("");
  const [error, setError] = useState("");

  const saving = savingTracker;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!allowedRef.current) return;
    setError("");
    setSavingTracker(true);

    try {
      const selectedUser = allUsers.find((u) => u.name === assignedName);
      const assigneeId = selectedUser?.id || null;

      // Construct detailed notes string containing ALL row info + style number
      const rowDetails = [
        `Performance Details for Vendor: ${row.vendor} | Style Number: ${row.style_number}`,
        `Product: ${row.product}`,
        `Shopify Listing: ${row.shopify_listing || "N/A"}`,
        `Units Sold: ${integer.format(row.sold || 0)}`,
        `Units Returned: ${integer.format(row.returned || 0)}`,
        `Return Rate: ${returnRate.toFixed(1)}%`,
        `Sales Revenue: ${money.format(row.sales || 0)}`,
        `Refunded Amount: ${money.format(row.refunded || 0)}`,
        `Refunded %: ${refundRate.toFixed(1)}%`,
        customNote.trim() ? `\nInstructions:\n${customNote.trim()}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      // Create task item in Task Tracker board (/api/v1/designer/pipeline/items) so it appears on http://localhost:5173/task-tracker AND syncs to Google Sheets
      await createPipelineItem({
        connectionKey: "default_connection",
        style: row.style_number,
        label: description,
        status: "Not Started",
        priority,
        assignedUser: assignedName,
        dueDate: due,
        note: rowDetails,
      }).unwrap();

      onClose();
    } catch (err: any) {
      setError(err?.data?.detail || err?.message || "Failed to assign task in Task Tracker.");
    } finally {
      setSavingTracker(false);
    }
  }

  return (
    <Modal title="Assign Task" subtitle={`Vendor: ${row.vendor} · Style ${row.style_number}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {/* Task Title */}
        <div>
          <label className="block text-xs font-bold text-slate-700">
            Task title
            <input
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2.5 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none shadow-2xs transition-all"
            />
          </label>
        </div>

        {/* Form Fields Grid */}
        <div className="grid gap-3 sm:grid-cols-3">
          {/* Custom Searchable Assign To Dropdown UI */}
          <label className="text-xs font-bold text-slate-700">
            Assign to
            <CustomAssigneeSelect
              users={allUsers}
              value={assignedName}
              onChange={setAssignedName}
              loading={metaUsers.length === 0}
            />
          </label>

          <label className="text-xs font-bold text-slate-700">
            Priority
            <div className="relative mt-1.5">
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="w-full appearance-none rounded-xl border border-slate-200 bg-white p-2 pr-8 text-xs font-semibold text-slate-800 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none shadow-2xs cursor-pointer transition-all"
              >
                <option value="Urgent">Urgent</option>
                <option value="High">High</option>
                <option value="Medium">Medium</option>
                <option value="Low">Low</option>
              </select>
              <ChevronDown size={13} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>
          </label>

          <label className="text-xs font-bold text-slate-700">
            Due date
            <input
              type="date"
              required
              value={due}
              onChange={(e) => setDue(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2 text-xs font-semibold text-slate-800 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none shadow-2xs transition-all"
            />
          </label>
        </div>

        {/* Row Performance Snapshot / Full Row Details */}
        <div className="rounded-xl border border-slate-200/90 bg-slate-50/60 p-3 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
              Row Information Attached To Task
            </span>
            <span className="text-xs font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">
              Style: {row.style_number}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs pt-1">
            <div>
              <span className="text-slate-400 block text-[10px]">Vendor</span>
              <span className="font-semibold text-slate-800">{row.vendor}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px]">Style Number</span>
              <span className="font-bold text-indigo-600">{row.style_number}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px]">Sold / Returned</span>
              <span className="font-semibold text-slate-800">
                {integer.format(row.sold)} / {integer.format(row.returned)} ({returnRate.toFixed(1)}%)
              </span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px]">Sales / Refunded</span>
              <span className="font-semibold text-slate-800">
                {money.format(row.sales)} / {money.format(row.refunded)} ({refundRate.toFixed(1)}%)
              </span>
            </div>
          </div>
          {row.product && (
            <div className="text-xs pt-1 border-t border-slate-200/60 mt-1">
              <span className="text-slate-400 block text-[10px]">Product</span>
              <span className="font-medium text-slate-700">{row.product}</span>
            </div>
          )}
        </div>

        {/* Additional Manager Notes / Instructions */}
        <div>
          <label className="block text-xs font-bold text-slate-700">
            Manager Notes / Additional Instructions
            <textarea
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              rows={2}
              placeholder="Add specific instructions for this style return review..."
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2.5 text-xs font-normal text-slate-800 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none shadow-2xs resize-none transition-all"
            />
          </label>
        </div>

        {error && <p className="rounded-xl bg-rose-50 p-2.5 text-xs text-rose-600 border border-rose-200 font-semibold">{error}</p>}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 transition-colors"
          >
            Cancel
          </button>
          <button aria-busy={Boolean(saving)}
            disabled={!canAssign || saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 transition-all disabled:opacity-60 cursor-pointer"
          >
            {saving ? (
              <>
                <UserCheck size={13} />
                Assigning Task…
              </>
            ) : (
              <>
                <UserCheck size={13} />
                
                {Boolean(saving) ? "Saving…" : "Assign Task"}
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
