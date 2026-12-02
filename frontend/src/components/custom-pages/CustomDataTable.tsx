import { ColumnHeaderEmoji } from "../table/ColumnMoveGrip";
import { resolveColumnColors, type ColumnColors } from "../../lib/columnColors";
import React, { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, AlertTriangle, ArrowDown, ArrowUp, Check, CheckCircle2, ChevronDown, ChevronRight, ArrowUpDown, ExternalLink, Palette, Play } from "lucide-react";
import { formatTemplateDate } from "../../lib/dates";
import { PRODUCT_TABLE_HEADER_CELL, PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";
import { useMasterColumns } from "../table/useMasterColumns";
import { MasterFilterBarMount, MasterRowFilterMarker } from "../table/MasterTableFilters";
import { CustomCell as MasterColumnCell } from "../panelColumns/PanelColumnControls";

const MASTER_COLUMN_WIDTH = 180;
import { AddableCombo, type ComboOption } from "../customer-master/AddableCombo";
import { EmojiLibraryPicker } from "./EmojiLibraryPicker";

interface CustomDataTableProps {
  storageKey?: string;
  headers: string[];
  columnOrder?: string[];
  onColumnOrderChange?: (order: string[]) => void;
  rows: Array<Record<string, any>>;
  visibleColumns: Record<string, boolean>;
  sortCol?: string;
  sortDir?: "asc" | "desc";
  onSort?: (column: string) => void;
  selectedRowIds?: string[];
  onToggleSelectAll?: () => void;
  onToggleSelectRow?: (rowId: string) => void;
  rowSelectable?: (row: Record<string, string>) => boolean;
  onRowClick?: (row: Record<string, string>) => void;
  editable?: boolean;
  readOnlyColumns?: string[];
  /** Starting widths for a template layout; a user resize still wins. */
  columnWidths?: Record<string, number>;
  /** Presentation-only labels; row keys, filters, sorting, and API fields stay unchanged. */
  columnLabels?: Record<string, string>;
  columnTypes?: Record<string, InferredColumnType>;
  emojiOptions?: Record<string, string[]>;
  removableDropdownOptions?: Record<string, string[]>;
  inlineEditColumns?: string[];
  onCreateDropdownOption?: (column: string, value: string) => Promise<string | null>;
  onDeleteDropdownOption?: (column: string, value: string) => Promise<boolean>;
  onApplyColumn?: (column: string, value: string) => Promise<void>;
  onClearColumn?: (column: string) => Promise<void>;
  dropdownMenuWidth?: number;
  compactDropdownColumns?: string[];
  showDropdownClearOption?: boolean;
  newRowIds?: string[];
  onCellChange?: (rowId: string, column: string, value: string) => void;
  onAddRow?: () => void;
  loading?: boolean;
  showSelection?: boolean;
  stickyColumnCount?: number;
  pinnedColumns?: readonly string[];
  productChrome?: boolean;
  /** Use Inventory's unscaled 12px body and 10px header typography. */
  typography?: "default" | "inventory";
  headerPills?: boolean;
  /** Keep configurable workspace values aligned with their centered headers. */
  centerCells?: boolean;
  suppressCellTooltips?: boolean;
  scrollLongCells?: boolean;
  showFullCellContent?: boolean;
  editOnDoubleClickOnly?: boolean;
  onConfigureColumnColor?: (column: string) => void;
  columnOverrides?: Record<string, ColumnColors>;
  renderCell?: (value: string, header: string, row: Record<string, string>) => ReactNode | undefined;
  onCellClick?: (header: string, row: Record<string, string>) => boolean | void;
  rowDepth?: (row: Record<string, string>) => number;
  rowExpandable?: (row: Record<string, string>) => boolean;
  rowExpanded?: (row: Record<string, string>) => boolean;
  onToggleRowExpanded?: (row: Record<string, string>) => void;
  renderExpandedRow?: (row: Record<string, string>) => ReactNode;
}

type MediaKind = "image" | "video";
export type InferredColumnType = "text" | "dropdown" | "integer" | "number" | "currency" | "percentage" | "date" | "datetime" | "boolean" | "emoji" | "color" | "url" | "image" | "video" | "email" | "phone" | "json";

function persistLocalPreference(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    try { localStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
  }
}

function parseNumericValue(value: string) {
  const text = value.trim();
  if (!text) return Number.NaN;
  const negativeParentheses = /^\(.*\)$/.test(text);
  const parsed = Number(text.replace(/[,$%€£₹\s()+]/g, ""));
  return Number.isFinite(parsed) ? (negativeParentheses ? -Math.abs(parsed) : parsed) : Number.NaN;
}

function formatTimestamp(value: string) {
  if (!value.trim()) return "";
  const normalized = /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function trendForValue(header: string, value: string): "positive" | "negative" | "neutral" | null {
  const text = value.trim();
  if (!text || (!/^[+-]/.test(text) && !/change|delta|adjust|variance|growth|increase|decrease|trend|difference|diff|movement/i.test(header))) return null;
  const number = parseNumericValue(text);
  if (!Number.isFinite(number)) return null;
  return number > 0 ? "positive" : number < 0 ? "negative" : "neutral";
}

function mediaKind(value: string, header: string, columnType?: InferredColumnType): MediaKind | null {
  const clean = value.trim();
  if (!/^(https?:\/\/|www\.)/i.test(clean)) return null;
  const path = clean.split(/[?#]/, 1)[0];
  // The URL itself is more reliable than a mixed-column inference or header.
  // This keeps a Shopify .jpg visible as an image even when the same column
  // also contains video links in other rows.
  if (/\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path)) return "image";
  if (/\.(mp4|webm|ogg|mov|m4v)$/i.test(path)) return "video";
  if (columnType === "image" || columnType === "video") return columnType;
  if (/\blink\b/i.test(header)) return null;
  if (/video|clip|movie/i.test(header) || /\.(mp4|webm|ogg|mov|m4v)$/i.test(path)) return "video";
  if (/image|photo|thumbnail|picture|media/i.test(header) || /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path)) return "image";
  return null;
}

function MediaCell({ href, kind, previewLeft = false }: { href: string; kind: MediaKind; previewLeft?: boolean }) {
  const anchorRef = useRef<HTMLAnchorElement>(null);
  const [preview, setPreview] = useState<{ left: number; top: number } | null>(null);
  const openPreview = () => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const scroller = anchor.closest(".custom-scrollbar")?.getBoundingClientRect();
    const header = anchor.closest("table")?.querySelector("thead")?.getBoundingClientRect();
    const previewWidth = 160;
    const previewHeight = 208;
    const gap = 8;
    const minTop = Math.max(8, (header?.bottom || scroller?.top || 0) + 6);
    const maxBottom = Math.min(window.innerHeight - 8, (scroller?.bottom || window.innerHeight) - 8);
    const placeAbove = rect.bottom + gap + previewHeight > maxBottom;
    const top = Math.max(minTop, Math.min(placeAbove ? rect.bottom - previewHeight : rect.top, maxBottom - previewHeight));
    const preferredLeft = previewLeft ? rect.left - previewWidth - gap : rect.right + gap;
    const left = Math.max(8, Math.min(preferredLeft, window.innerWidth - previewWidth - 8));
    setPreview({ left, top });
  };
  useEffect(() => {
    if (!preview) return;
    const close = () => setPreview(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [preview]);
  return <div className="relative inline-block" onMouseEnter={openPreview} onMouseLeave={() => setPreview(null)}>
    <a ref={anchorRef} href={href} target="_blank" rel="noopener noreferrer" onClick={event => event.stopPropagation()} className="relative block h-11 w-11 cursor-pointer overflow-hidden rounded-md border border-dark-border bg-dark-bg3">
      {kind === "image" ? <img src={href} alt="" loading="lazy" className="h-full w-full object-cover" /> : <><video src={href} muted playsInline preload="metadata" className="h-full w-full object-cover" /><span className="pointer-events-none absolute inset-0 grid place-items-center bg-black/20 text-white"><Play size={14} fill="currentColor" /></span></>}
    </a>
    {preview && createPortal(<div className="pointer-events-none fixed z-[10020] h-52 w-40 overflow-hidden rounded-xl border border-dark-border bg-dark-bg3 shadow-2xl" style={{ left: preview.left, top: preview.top }}>
      {kind === "image" ? <img src={href} alt="" className="h-full w-full object-cover" /> : <video src={href} muted autoPlay loop playsInline preload="metadata" className="h-full w-full object-cover" />}
    </div>, document.body)}
  </div>;
}

export function LongTextCell({ value, header, previewLeft = false, previewText, className = "block w-full truncate text-dark-text2" }: { value: string; header: string; previewLeft?: boolean; previewText?: string; className?: string }) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const [preview, setPreview] = useState<{ left: number; top: number; width: number } | null>(null);

  const clearTimers = () => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  };
  const openPreview = () => {
    clearTimers();
    openTimer.current = window.setTimeout(() => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(420, Math.max(260, window.innerWidth - 24));
      const estimatedHeight = Math.min(240, Math.max(96, Math.ceil(value.length / 46) * 20 + 50));
      const below = rect.bottom + 8;
      const top = below + estimatedHeight <= window.innerHeight - 12
        ? below
        : Math.max(12, rect.top - estimatedHeight - 8);
      const preferredLeft = previewLeft ? rect.right - width : rect.left;
      const left = Math.max(12, Math.min(preferredLeft, window.innerWidth - width - 12));
      setPreview({ left, top, width });
    }, 180);
  };
  const scheduleClose = () => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    openTimer.current = null;
    closeTimer.current = window.setTimeout(() => setPreview(null), 120);
  };
  const keepOpen = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };

  useEffect(() => {
    if (!preview) return;
    const close = () => setPreview(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [preview]);
  useEffect(() => clearTimers, []);

  return <>
    <span ref={anchorRef} onMouseEnter={openPreview} onMouseLeave={scheduleClose} className={className}>
      {previewText ?? value}
    </span>
    {preview && createPortal(
      <div
        role="tooltip"
        onMouseEnter={keepOpen}
        onMouseLeave={scheduleClose}
        className="fixed z-[10020] max-h-[min(260px,calc(100vh-24px))] overflow-y-auto rounded-lg border border-dark-border2 bg-dark-bg2 p-3 text-left shadow-2xl shadow-black/35 ring-1 ring-white/5 custom-scrollbar"
        style={{ left: preview.left, top: preview.top, width: preview.width }}
      >
        <div className="mb-1.5 text-[9px] font-bold uppercase tracking-wider text-indigo-300">{header}</div>
        <div className="whitespace-pre-wrap break-words text-[12px] leading-5 text-dark-text">{value}</div>
      </div>,
      document.body,
    )}
  </>;
}

export function CompactValueBadge({ value, tone = "indigo", wrap = false }: { value: string; tone?: "indigo" | "emerald" | "amber" | "red"; wrap?: boolean }) {
  const colors = tone === "red"
    ? "border-red-500/30 bg-red-500/10 text-red-200"
    : tone === "emerald"
    ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-200"
    : tone === "amber"
      ? "border-amber-500/25 bg-amber-500/10 text-amber-200"
      : "border-indigo-500/25 bg-indigo-500/10 text-indigo-200";
  return <span className={`inline-flex max-w-full rounded-md border px-2.5 py-1.5 text-[11px] font-semibold ${wrap ? "whitespace-normal break-words text-left leading-4" : "truncate leading-none"} ${colors}`} >{value || "—"}</span>;
}

function PortalValuesCell({ items, previewLeft, channels = false, wrap = false }: { items: string[]; previewLeft: boolean; channels?: boolean; wrap?: boolean }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [popup, setPopup] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number } | null>(null);

  const syncPopup = () => {
    const details = detailsRef.current;
    if (!details?.open) { setPopup(null); return; }
    const rect = details.getBoundingClientRect();
    const width = Math.min(channels ? 380 : 360, window.innerWidth - 24);
    const preferredLeft = previewLeft ? rect.right - width : rect.left;
    const left = Math.max(12, Math.min(preferredLeft, window.innerWidth - width - 12));
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const expectedHeight = Math.min(190, Math.ceil(items.length / 3) * 30 + 24);
    const placeAbove = spaceBelow < expectedHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.max(40, Math.min(190, (placeAbove ? spaceAbove : spaceBelow) - 6));
    setPopup({ left, width, maxHeight, ...(placeAbove ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }) });
  };

  useEffect(() => {
    if (!popup) return;
    const close = () => {
      detailsRef.current?.removeAttribute("open");
      setPopup(null);
    };
    const dismiss = (event: PointerEvent) => {
      if (!detailsRef.current?.contains(event.target as Node) && !popupRef.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [popup]);

  return <details ref={detailsRef} name="custom-page-cell-popover" className="relative inline-block max-w-full text-left" onClick={event => event.stopPropagation()} onToggle={syncPopup}>
    <summary className={`flex cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden ${wrap ? "flex-wrap" : ""}`}>
      {channels
        ? <span className={`inline-flex rounded-md border border-indigo-500/25 bg-indigo-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-200 ${wrap ? "max-w-full whitespace-normal break-words leading-4" : "max-w-[124px] truncate leading-none"}`} title={items[0]}>{items[0]}</span>
        : <span className={`inline-flex rounded-md border border-dark-border/70 bg-dark-bg3 px-2 py-1 text-[10px] font-medium text-dark-text2 ${wrap ? "max-w-full whitespace-normal break-words leading-4" : "max-w-[112px] truncate leading-none"}`} title={items[0]}>{items[0]}</span>}
      <span className={channels
        ? "inline-flex shrink-0 rounded-md border border-indigo-500/25 bg-indigo-500/15 px-2 py-1.5 text-[10px] font-bold leading-none text-indigo-200"
        : "inline-flex shrink-0 rounded-md border border-indigo-500/25 bg-indigo-500/15 px-1.5 py-1 text-[9px] font-bold leading-none text-indigo-300"}>+{items.length - 1} more</span>
    </summary>
    {popup && createPortal(<div ref={popupRef} role="tooltip" className={`fixed z-[10020] overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 shadow-xl shadow-black/40 ring-1 ring-white/5 ${channels ? "p-2.5" : "p-2"}`} style={popup} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      <div className={`flex flex-wrap ${channels ? "gap-1.5" : "gap-1"}`}>{items.map((item, index) => <span key={`${item}-${index}`} className={channels
        ? "rounded-md border border-indigo-500/20 bg-indigo-500/10 px-2.5 py-1.5 text-[11px] font-medium leading-tight text-indigo-100"
        : "rounded bg-dark-bg3 px-2 py-1 text-[10px] leading-tight text-dark-text2 ring-1 ring-dark-border/60"}>{item}</span>)}</div>
    </div>, document.body)}
  </details>;
}

function SalesChannelsCell({ value, previewLeft = false, wrap = false }: { value: string; previewLeft?: boolean; wrap?: boolean }) {
  const channels = value.split(/[,;|]/).map(item => item.trim()).filter(Boolean);
  if (!channels.length) return "—";
  if (channels.length === 1) return <CompactValueBadge value={channels[0]} wrap={wrap} />;
  return <PortalValuesCell items={channels} previewLeft={previewLeft} channels wrap={wrap} />;
}

function multiValueItems(value: string) {
  const text = value.trim();
  // Keep a normal thousands-formatted number (for example 1,000) as one value.
  // A formatted date ("Oct 13, 2026") is one value, not a comma list.
  if (/^[A-Z][a-z]{2} \d{1,2}, \d{4}(?:, .+)?$/.test(text)) return [];
  if (/^(?:(?:INR|USD|EUR|GBP)\s*|[$€£])?[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) return [];
  return text.split(/[,;|]/).map(item => item.trim()).filter(Boolean);
}

function MultiValueCell({ value, previewLeft = false, wrap = false }: { value: string; previewLeft?: boolean; wrap?: boolean }) {
  const items = multiValueItems(value);
  if (items.length < 2) return value;
  return <PortalValuesCell items={items} previewLeft={previewLeft} wrap={wrap} />;
}

function CheckboxCell({ checked, onChange }: { checked: boolean; onChange: () => void }) {
  return <button data-cell-value type="button" role="checkbox" aria-checked={checked} onClick={event => { event.stopPropagation(); onChange(); }} className={`group grid h-8 w-8 place-items-center rounded-lg border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${checked ? "border-emerald-400 bg-emerald-500 text-white shadow-sm shadow-emerald-500/20" : "border-slate-300 bg-white text-slate-500 hover:border-emerald-400 hover:bg-emerald-50 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:bg-emerald-500/10"}`} title={checked ? "Marked — click to clear" : "Not marked — click to mark"}><Check size={15} strokeWidth={3} className={checked ? "scale-100 opacity-100" : "scale-75 opacity-0 transition-all group-hover:scale-100 group-hover:opacity-50"} /></button>;
}

function AvailabilityStatus({ available }: { available: boolean }) {
  const colors = available
    ? "border-emerald-600 bg-emerald-600 text-white"
    : "border-red-600 bg-red-600 text-white";
  const StatusIcon = available ? CheckCircle2 : AlertCircle;
  return (
    <span
      data-cell-value
      role="status"
      aria-label={available ? "Image alt text available" : "Image alt text missing"}
      className={`inline-flex max-w-full items-center justify-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-bold leading-tight shadow-sm ${colors}`}
    >
      <StatusIcon size={12} className="shrink-0" />
      <span className="truncate">{available ? "Available" : "Missing"}</span>
    </span>
  );
}

function EmojiCell({ value, previewLeft = false, onChange, onApplyColumn, onClearColumn }: { value: string; previewLeft?: boolean; onChange: (value: string) => void; onApplyColumn?: () => Promise<void>; onClearColumn?: () => Promise<void> }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [applyingColumn, setApplyingColumn] = useState(false);
  const [clearingColumn, setClearingColumn] = useState(false);
  return <details ref={detailsRef} name="custom-page-cell-popover" data-interactive-cell="true" className="group/emoji relative inline-block" onClickCapture={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <summary
      data-interactive-cell="true"
      onClick={event => event.stopPropagation()}
      className="grid h-7 min-w-7 cursor-pointer list-none place-items-center rounded border border-dark-border bg-dark-bg3 px-1 text-xs leading-none hover:bg-dark-bg2 [&::-webkit-details-marker]:hidden"
      title="Click to choose an emoji"
    >{value || "＋"}</summary>
    <span className={`absolute top-full z-50 mt-1.5 hidden w-[300px] overflow-hidden rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/40 ring-1 ring-white/5 group-open/emoji:block ${previewLeft ? "right-0" : "left-0"}`}>
      <EmojiLibraryPicker height={320} onSelect={emoji => { onChange(emoji); detailsRef.current?.removeAttribute("open"); }} />
      {value && <span className="mt-2 block space-y-2"><button type="button" onClick={() => { onChange(""); detailsRef.current?.removeAttribute("open"); }} className="w-full rounded border border-dark-border px-2 py-1.5 text-[9px] font-semibold text-dark-text3 hover:bg-dark-bg3">Reset this row</button><span className="grid grid-cols-2 gap-2">{onApplyColumn && <button type="button" disabled={applyingColumn || clearingColumn} onClick={async () => { setApplyingColumn(true); try { await onApplyColumn(); detailsRef.current?.removeAttribute("open"); } finally { setApplyingColumn(false); } }} className="rounded border border-indigo-500/30 bg-indigo-500/10 px-2 py-1.5 text-[9px] font-semibold text-indigo-700 hover:bg-indigo-500/15 disabled:opacity-60 dark:text-indigo-300">{applyingColumn ? "Applying..." : "Apply to whole column"}</button>}{onClearColumn && <button type="button" disabled={clearingColumn || applyingColumn} onClick={async () => { setClearingColumn(true); try { await onClearColumn(); detailsRef.current?.removeAttribute("open"); } finally { setClearingColumn(false); } }} className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[9px] font-semibold text-amber-700 hover:bg-amber-500/15 disabled:opacity-60 dark:text-amber-300">{clearingColumn ? "Resetting..." : "Reset whole column"}</button>}</span></span>}
    </span>
  </details>;
}

const normalizeHexColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim().toUpperCase() : "";

function ColorCell({ value, previewLeft = false, onChange, onApplyColumn, onClearColumn }: { value: string; previewLeft?: boolean; onChange: (value: string) => void; onApplyColumn?: (color?: string) => Promise<void>; onClearColumn?: () => Promise<void> }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [applyingColumn, setApplyingColumn] = useState(false);
  const [clearingColumn, setClearingColumn] = useState(false);
  const color = normalizeHexColor(value);
  const [selectedColor, setSelectedColor] = useState(color || "#6366F1");
  useEffect(() => {
    setSelectedColor(normalizeHexColor(value) || "#6366F1");
  }, [value]);
  return <details ref={detailsRef} name="custom-page-cell-popover" data-interactive-cell="true" className="group/color relative inline-block" onClickCapture={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <summary data-interactive-cell="true" onClick={event => event.stopPropagation()} className="inline-flex h-8 w-9 cursor-pointer list-none items-center justify-center rounded-md border border-dark-border bg-dark-bg3 p-1 hover:bg-dark-bg2 [&::-webkit-details-marker]:hidden" title={color || "Choose a color"}>
      <span className="h-5 w-5 shrink-0 rounded border border-black/15 shadow-sm" style={{ backgroundColor: color || "transparent", backgroundImage: color ? undefined : "linear-gradient(135deg, transparent 43%, #94a3b8 44%, #94a3b8 56%, transparent 57%)" }} />
    </summary>
    <span className={`absolute top-full z-50 mt-1.5 hidden w-[260px] space-y-2.5 rounded-lg border border-dark-border bg-dark-bg2 p-3 text-left shadow-xl shadow-black/40 ring-1 ring-white/5 group-open/color:block ${previewLeft ? "right-0" : "left-0"}`}>
      <span className="block text-[10px] font-bold uppercase tracking-wider text-dark-text2">Choose color</span>
      <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-dark-border bg-dark-bg px-2.5 py-1.5 hover:bg-dark-bg3">
        <span className="text-[11px] font-medium text-dark-text3">Color picker</span>
        <input type="color" value={selectedColor} onChange={event => setSelectedColor(event.target.value.toUpperCase())} className="h-7 w-10 cursor-pointer rounded border-0 bg-transparent p-0" aria-label="Choose color" />
      </label>
      <div className="pt-1">
        <span className="mb-1.5 block text-[9px] font-semibold uppercase tracking-wider text-dark-text3">Where do you want to apply?</span>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => { onChange(selectedColor); detailsRef.current?.removeAttribute("open"); }} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-2 text-center text-[10px] font-bold text-dark-text transition-colors hover:border-indigo-400 hover:text-indigo-400">
            This cell
          </button>
          <button type="button" disabled={applyingColumn || !onApplyColumn} onClick={async () => {
            if (!onApplyColumn) {
              onChange(selectedColor);
              detailsRef.current?.removeAttribute("open");
              return;
            }
            setApplyingColumn(true);
            try {
              await onApplyColumn(selectedColor);
              detailsRef.current?.removeAttribute("open");
            } finally {
              setApplyingColumn(false);
            }
          }} className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-2 text-center text-[10px] font-bold text-indigo-300 transition-colors hover:bg-indigo-500/25 disabled:opacity-50">
            {applyingColumn ? "Applying..." : "Whole column"}
          </button>
        </div>
      </div>
      {(color || onClearColumn) && <div className="flex items-center justify-between border-t border-dark-border/80 pt-2 text-[10px]">
        <button type="button" onClick={() => { onChange(""); detailsRef.current?.removeAttribute("open"); }} className="font-semibold text-dark-text3 hover:text-red-400">
          Reset cell
        </button>
        {onClearColumn && <button type="button" disabled={clearingColumn} onClick={async () => {
          setClearingColumn(true);
          try {
            await onClearColumn();
            detailsRef.current?.removeAttribute("open");
          } finally {
            setClearingColumn(false);
          }
        }} className="font-semibold text-amber-500/80 hover:text-amber-400 disabled:opacity-50">
          {clearingColumn ? "Resetting…" : "Reset whole column"}
        </button>}
      </div>}
    </span>
  </details>;
}

function EditableValueCell({ value, type, header, previewLeft = false, columnHasValue, onChange, onApplyColumn, onClearColumn }: {
  value: string;
  type: InferredColumnType;
  header: string;
  previewLeft?: boolean;
  columnHasValue: boolean;
  onChange: (value: string) => void;
  onApplyColumn?: () => Promise<void>;
  onClearColumn?: () => Promise<void>;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [applyingColumn, setApplyingColumn] = useState(false);
  const [clearingColumn, setClearingColumn] = useState(false);
  const close = () => detailsRef.current?.removeAttribute("open");
  const editor = type === "boolean"
    ? <span className="grid grid-cols-2 gap-1.5">{[["true", "Checked"], ["false", "Unchecked"]].map(([next, label]) => <button key={next} type="button" onClick={() => onChange(next)} className={`h-8 rounded-md border text-[10px] font-bold ${value === next ? "border-indigo-500 bg-indigo-500/15 text-indigo-300" : "border-dark-border bg-dark-bg text-dark-text3 hover:bg-dark-bg3"}`}>{label}</button>)}</span>
    : type === "text"
      ? <textarea value={value} maxLength={10000} onChange={event => onChange(event.target.value)} placeholder={`Enter ${header.toLocaleLowerCase()}`} className="input-field min-h-20 w-full resize-y py-2 text-[11px]" />
      : <input type={type === "date" ? "date" : type === "datetime" ? "datetime-local" : ["url", "image", "video"].includes(type) ? "url" : type === "email" ? "email" : type === "phone" ? "tel" : ["integer", "number"].includes(type) ? "number" : "text"} step={type === "number" ? "any" : undefined} value={value} onChange={event => onChange(event.target.value)} placeholder={`Enter ${header.toLocaleLowerCase()}`} className="input-field h-9 w-full text-[11px]" />;
  return <details ref={detailsRef} name="custom-page-cell-popover" className="group/edit-value relative inline-block max-w-full text-left" onClick={event => event.stopPropagation()}>
    <summary className="flex min-h-8 cursor-pointer list-none items-center rounded-md border border-transparent px-1.5 hover:border-indigo-500/25 hover:bg-indigo-500/5 [&::-webkit-details-marker]:hidden" title={`Edit ${header}`}>
      {type === "boolean" ? <span className={`inline-flex items-center gap-1.5 text-[10px] font-bold ${/^(true|yes|1)$/i.test(value) ? "text-emerald-500" : "text-slate-400"}`}><span className={`grid h-4 w-4 place-items-center rounded border ${/^(true|yes|1)$/i.test(value) ? "border-emerald-500 bg-emerald-500 text-white" : "border-slate-300 dark:border-dark-border"}`}>{/^(true|yes|1)$/i.test(value) && <Check size={10} strokeWidth={3} />}</span>{/^(true|yes|1)$/i.test(value) ? "Checked" : "Unchecked"}</span> : <span className="max-w-full truncate">{renderCellContent(value, header, previewLeft, type) || "—"}</span>}
    </summary>
    <span className={`absolute top-full z-50 mt-1.5 hidden w-[290px] space-y-2 rounded-lg border border-dark-border bg-dark-bg2 p-2.5 shadow-xl shadow-black/40 ring-1 ring-white/5 group-open/edit-value:block ${previewLeft ? "right-0" : "left-0"}`}>
      <span className="block text-[9px] font-bold uppercase tracking-wide text-dark-text3">Edit this row</span>
      {editor}
      {value && <button type="button" onClick={() => onChange("")} className="h-8 w-full rounded-md border border-dark-border text-[9px] font-semibold text-dark-text3 hover:bg-dark-bg3">Reset this row</button>}
      {(value || columnHasValue) && <span className="grid grid-cols-2 gap-2">{value && onApplyColumn && <button type="button" disabled={applyingColumn || clearingColumn} onClick={async () => { setApplyingColumn(true); try { await onApplyColumn(); close(); } finally { setApplyingColumn(false); } }} className="rounded border border-indigo-500/30 bg-indigo-500/10 px-2 py-1.5 text-[9px] font-semibold text-indigo-700 hover:bg-indigo-500/15 disabled:opacity-60 dark:text-indigo-300">{applyingColumn ? "Applying..." : "Apply to whole column"}</button>}{columnHasValue && onClearColumn && <button type="button" disabled={clearingColumn || applyingColumn} onClick={async () => { setClearingColumn(true); try { await onClearColumn(); close(); } finally { setClearingColumn(false); } }} className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[9px] font-semibold text-amber-700 hover:bg-amber-500/15 disabled:opacity-60 dark:text-amber-300">{clearingColumn ? "Resetting..." : "Reset whole column"}</button>}</span>}
    </span>
  </details>;
}

function TextWithLinks({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s]+|www\.[^\s]+)/gi);
  return <span className="whitespace-pre-wrap break-words text-dark-text2">{parts.map((part, index) => {
    if (!/^(https?:\/\/|www\.)/i.test(part)) return <React.Fragment key={index}>{part}</React.Fragment>;
    const suffix = part.match(/[.,;:!?\])]+$/)?.[0] || "";
    const url = suffix ? part.slice(0, -suffix.length) : part;
    const href = url.startsWith("www.") ? `https://${url}` : url;
    return <React.Fragment key={index}><a href={href} target="_blank" rel="noopener noreferrer" onClick={event => event.stopPropagation()} className="break-all text-indigo-400 hover:text-indigo-300 hover:underline">{url}</a>{suffix}</React.Fragment>;
  })}</span>;
}

function renderCellContent(value: string, header: string, previewLeft = false, columnType?: InferredColumnType, productsTemplate = false, backendTone?: string, showFullCellContent = false) {
  if (!value) return "—";
  const text = value.trim();
  if (/^last\s+(?:synced|updated)(?:\s*\/\s*updated)?$/i.test(header.trim()) || /^last\s+synced\s*\/\s*updated$/i.test(header.trim())) {
    const parsed = new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(text) ? text : `${text.replace(" ", "T")}Z`);
    if (!Number.isNaN(parsed.getTime())) return <span className="inline-flex flex-col items-center leading-tight"><span className="font-semibold text-dark-text2">{parsed.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span><span className="mt-1 text-[9px] text-dark-text3">{parsed.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span></span>;
  }
  if (columnType === "color") {
    const color = normalizeHexColor(text);
    if (color) return <span className="inline-flex items-center"><span className="h-5 w-5 rounded border border-black/15 shadow-sm" style={{ backgroundColor: color }} title={color} /></span>;
  }
  if (/^sales channels?$/i.test(header.trim())) return <SalesChannelsCell value={text} previewLeft={previewLeft} wrap={showFullCellContent} />;
  if (/^(https?:\/\/|www\.)[^\s]+$/i.test(text)) {
    const href = text.startsWith("www.") ? `https://${text}` : text;
    const kind = mediaKind(href, header, columnType);
    if (kind) return <MediaCell href={href} kind={kind} previewLeft={previewLeft} />;
    const compactUrl = productsTemplate || columnType === "url";
    return <a href={href} target="_blank" rel="noopener noreferrer" onClick={event => event.stopPropagation()} className={compactUrl ? "inline-flex h-7 w-7 items-center justify-center rounded-md border border-indigo-200 bg-indigo-50 text-indigo-500 transition-colors hover:border-indigo-300 hover:bg-indigo-100 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20" : "inline-flex h-10 w-10 items-center justify-center rounded-md border border-sky-500/20 bg-sky-500/10 text-sky-500 transition-colors hover:bg-sky-500/20 hover:text-sky-400"} title={compactUrl ? `Open ${header}` : text} aria-label={`Open ${header}`}><ExternalLink size={compactUrl ? 12 : 15} /></a>;
  }
  if (columnType === "email" || columnType === "phone" || /email|e-mail|phone|mobile|telephone|contact number/i.test(header)) {
    const contacts = text.split(/[;,\n|]+/).map(item => item.trim()).filter(Boolean);
    const actionable = contacts.map(item => {
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item)) return { value: item, href: `mailto:${item}`, kind: "email" as const };
      const phone = item.replace(/[^\d+]/g, "");
      if (phone.replace(/\D/g, "").length >= 7) return { value: item, href: `tel:${phone}`, kind: "phone" as const };
      return { value: item, href: "", kind: "text" as const };
    });
    return <span className="flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1">{actionable.map((item, index) => item.href ? <a key={`${item.value}-${index}`} href={item.href} onClick={event => event.stopPropagation()} className={`max-w-full truncate font-medium hover:underline ${item.kind === "email" ? "text-indigo-600 dark:text-indigo-300" : "text-sky-600 dark:text-sky-300"}`} title={`${item.kind === "email" ? "Email" : "Call"} ${item.value}`}>{item.value}</a> : <span key={`${item.value}-${index}`}>{item.value}</span>)}</span>;
  }
  if (/(https?:\/\/|www\.)/i.test(text)) return <TextWithLinks text={text} />;
  if (/tags?|labels?|categories/i.test(header) && /[,;|]/.test(text)) {
    return <MultiValueCell value={text} previewLeft={previewLeft} wrap={showFullCellContent} />;
  }
  if (multiValueItems(text).length > 1) return <MultiValueCell value={text} previewLeft={previewLeft} wrap={showFullCellContent} />;
  if (productsTemplate && /price|retail|wholesale|cost|amount/i.test(header)) {
    const priceValue = text.replace(/^(?:INR|USD|EUR|GBP)\s*/i, "");
    if (Number.isFinite(parseNumericValue(priceValue))) return <span className="box-border inline-flex h-8 w-[80px] max-w-full items-center justify-center rounded-lg border border-solid border-[rgb(var(--input-border))] bg-[rgb(var(--input))] px-1 text-center text-[11px] font-medium tabular-nums text-dark-text">{text}</span>;
  }
  const trend = trendForValue(header, text);
  if (trend) {
    const colors = trend === "positive" ? "border-emerald-400/50 bg-emerald-500/10 text-emerald-400" : trend === "negative" ? "border-red-400/50 bg-red-500/10 text-red-400" : "border-slate-500/35 bg-slate-500/10 text-slate-400";
    return <span className={`inline-flex items-center rounded-full border px-1.5 py-px text-[10px] font-bold leading-4 tabular-nums ${colors}`}>{trend === "positive" && !text.startsWith("+") ? "+" : ""}{text}</span>;
  }
  const lower = text.toLowerCase();
  const normalized = lower.replace(/[\s\-_]+/g, " ").replace(/[.!?:;,'"]/g, "").trim();

  let status: "emerald" | "amber" | "rose" | null = null;
  if (backendTone === "green" || backendTone === "emerald") {
    status = "emerald";
  } else if (backendTone === "yellow" || backendTone === "amber") {
    status = "amber";
  } else if (backendTone === "red" || backendTone === "rose") {
    status = "rose";
  } else {
    // Client-side classification fallback
    const negative = [
      "inactive", "disapproved", "critical", "failed", "failure", "error",
      "mismatch", "mismatched", "missing", "data not synced", "not synced",
      "unsynced", "blocked", "no", "false", "out of stock", "out_of_stock",
      "red", "rejected", "disabled", "cancelled", "canceled", "unassigned"
    ];
    const warning = [
      "pending", "partial", "partially synced", "partially_synced", "in progress",
      "in_progress", "medium", "draft", "warning", "review", "in review", "under review",
      "on hold", "hold", "waiting", "needs attention", "attention", "queued", "scheduled", "yellow", "amber", "orange"
    ];
    const positive = [
      "active", "activated", "approved", "available", "completed", "complete",
      "success", "successed", "successful", "synced", "healthy", "passed", "pass",
      "yes", "true", "in stock", "in_stock", "live", "published", "resolved", "done", "verified", "green"
    ];

    const matches = (options: string[]) => options.some(option => normalized === option || normalized.startsWith(`${option} `));
    status = matches(negative) ? "rose" : matches(warning) ? "amber" : matches(positive) ? "emerald" : null;
  }

  if (!status) return text;

  // Solid status pills match the Products table.
  const colors = status === "emerald"
    ? "border-emerald-600 bg-emerald-600 text-white"
    : status === "amber"
    ? "border-amber-500 bg-amber-500 text-slate-950"
    : "border-red-600 bg-red-600 text-white";

  const StatusIcon = status === "emerald" ? CheckCircle2 : status === "amber" ? AlertTriangle : AlertCircle;
  return <span className={`inline-flex max-w-full items-center justify-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-bold leading-tight shadow-sm ${colors}`}><StatusIcon size={12} className="shrink-0" /><span className="truncate">{text}</span></span>;
}

function numericTextClass(header: string) {
  if (/stock|inventory|available|quantity|\bqty\b/i.test(header)) return "text-emerald-500 dark:text-emerald-400";
  if (/volume|views?|sales?|sold|orders?|units?/i.test(header)) return "text-blue-600 dark:text-blue-400";
  return "text-indigo-800 dark:text-indigo-200";
}

function inferColumnWidth(header: string, rows: Array<Record<string, string>>, columnType?: InferredColumnType) {
  const sample = rows.map(row => (row[header] || "").trim()).filter(Boolean).slice(0, 50);
  const headerWidth = Math.min(320, Math.max(76, Math.ceil(header.trim().length * 6.5 + 42)));
  if (/^style number$/i.test(header.trim())) return Math.max(headerWidth, 180);
  if (/^image alt$/i.test(header.trim())) return Math.max(headerWidth, 190);
  if (/^sales channels?$/i.test(header.trim())) return Math.max(headerWidth, 170);
  if (columnType === "image" || columnType === "video" || /image|photo|thumbnail|picture|video|media/i.test(header) || sample.some(value => Boolean(mediaKind(value, header, columnType)))) return Math.max(headerWidth, header.trim().split(/\s+/).length > 1 ? 112 : 70);
  if (columnType === "url" || /url|link/i.test(header)) return Math.max(headerWidth, 76);
  if (/notes?|comment/i.test(header)) return Math.max(headerWidth, 180);
  if (/description|details?|condition|address/i.test(header)) return Math.max(headerWidth, 240);
  if (columnType === "date" || columnType === "datetime" || /date|time|created|updated/i.test(header)) return Math.max(headerWidth, 132);
  if (sample.length && sample.filter(value => /^[$€£]?[-+]?\d[\d,.%\s]*$/.test(value)).length / sample.length >= 0.8) return Math.max(headerWidth, 112);
  if (/status|priority|type|category/i.test(header)) return Math.max(headerWidth, 150);
  return Math.min(250, Math.max(120, Math.max(header.length, ...sample.map(value => value.length), 12) * 7 + 30));
}

export const CustomDataTable: React.FC<CustomDataTableProps> = ({
  storageKey = "custom-page", headers, columnOrder: controlledColumnOrder, onColumnOrderChange, rows, visibleColumns, sortCol, sortDir = "asc", onSort,
  selectedRowIds = [], onToggleSelectAll, onToggleSelectRow, rowSelectable, onRowClick, editable = false,
  readOnlyColumns = [], columnWidths, columnLabels = {}, columnTypes = {}, emojiOptions = {}, removableDropdownOptions = {}, inlineEditColumns = [], onCreateDropdownOption, onDeleteDropdownOption, onApplyColumn, onClearColumn, newRowIds = [], onCellChange, onAddRow, loading = false,
  dropdownMenuWidth = 220, compactDropdownColumns = [], showDropdownClearOption = true,
  showSelection, stickyColumnCount = 0, pinnedColumns, productChrome = false, typography = "default", headerPills = false, centerCells = false, suppressCellTooltips = false, scrollLongCells = false, showFullCellContent = false, editOnDoubleClickOnly = false, columnOverrides = {}, onConfigureColumnColor, renderCell, onCellClick, rowDepth, rowExpandable, rowExpanded, onToggleRowExpanded, renderExpandedRow,
}) => {
  const [columnOrder, setColumnOrder] = useState<string[]>(() => { try { const saved: string[] = JSON.parse(localStorage.getItem(`${storageKey}:column-order`) || "[]"); return [...saved.filter(item => headers.includes(item)), ...headers.filter(item => !saved.includes(item))]; } catch { return headers; } });
  const [savedWidths, setSavedWidths] = useState<Record<string, number>>(() => { try { return JSON.parse(localStorage.getItem(`${storageKey}:column-widths`) || "{}"); } catch { return {}; } });
  const [rowOrder, setRowOrder] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(`${storageKey}:row-order`) || "[]"); } catch { return []; } });
  const [editingCell, setEditingCell] = useState("");
  const rowClickTimer = useRef<number | null>(null);
  const tableRootRef = useRef<HTMLDivElement>(null);
  // Columns, filters and pills added on Master Template; this table keeps its own values.
  const master = useMasterColumns(storageKey);
  const inferredWidthsByTable = useRef(new Map<string, Record<string, number>>());
  const inlineEditColumnSet = useMemo(() => new Set(inlineEditColumns), [inlineEditColumns]);
  const compactDropdownColumnSet = useMemo(() => new Set(compactDropdownColumns), [compactDropdownColumns]);
  const useHeaderPills = headerPills || Boolean(onConfigureColumnColor) || (headers.includes("Order #") && headers.includes("Work Status"));
  const headerCellClass = productChrome || useHeaderPills ? PRODUCT_TABLE_HEADER_CELL : "px-3 py-3";

  useEffect(() => () => {
    if (rowClickTimer.current !== null) window.clearTimeout(rowClickTimer.current);
  }, []);

  useEffect(() => {
    const root = tableRootRef.current;
    if (!root) return;
    const closePopovers = (except?: HTMLDetailsElement | null) => {
      root.querySelectorAll<HTMLDetailsElement>('details[name="custom-page-cell-popover"][open]').forEach(details => {
        if (details !== except) details.removeAttribute("open");
      });
    };
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      const activeDetails = target instanceof Element
        ? target.closest<HTMLDetailsElement>('details[name="custom-page-cell-popover"]')
        : null;
      closePopovers(activeDetails);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closePopovers();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  useEffect(() => setColumnOrder(current => [...current.filter(item => headers.includes(item)), ...headers.filter(item => !current.includes(item))]), [headers]);
  useEffect(() => {
    try { setSavedWidths(JSON.parse(localStorage.getItem(`${storageKey}:column-widths`) || "{}")); }
    catch { setSavedWidths({}); }
  }, [storageKey]);
  useEffect(() => {
    const syncOrder = (event: Event) => {
      const detail = (event as CustomEvent<{ storageKey: string; order: string[] }>).detail;
      if (detail?.storageKey === storageKey && Array.isArray(detail.order)) setColumnOrder([...detail.order.filter(item => headers.includes(item)), ...headers.filter(item => !detail.order.includes(item))]);
    };
    window.addEventListener("custom-page-column-order", syncOrder);
    return () => window.removeEventListener("custom-page-column-order", syncOrder);
  }, [headers, storageKey]);

  const rowsWithIds = useMemo(() => rows.map((row, index) => ({ row, rowId: row._row_id || String(index) })), [rows]);
  const columnsWithValues = useMemo(() => new Set(headers.filter(header => rows.some(row => Boolean((row[header] || "").trim())))), [headers, rows]);
  const hierarchyVisible = useMemo(() => rows.some(row => (rowDepth?.(row) || 0) > 0 || Boolean(rowExpandable?.(row))), [rowDepth, rowExpandable, rows]);
  const orderedRows = useMemo(() => {
    if (hierarchyVisible) return rowsWithIds;
    const byId = new Map(rowsWithIds.map(item => [item.rowId, item]));
    return [...rowOrder.map(rowId => byId.get(rowId)).filter((item): item is { row: Record<string, string>; rowId: string } => Boolean(item)), ...rowsWithIds.filter(item => !rowOrder.includes(item.rowId))];
  }, [hierarchyVisible, rowOrder, rowsWithIds]);
  const effectiveColumnOrder = controlledColumnOrder
    ? [...controlledColumnOrder.filter(header => headers.includes(header)), ...headers.filter(header => !controlledColumnOrder.includes(header))]
    : columnOrder;
  const visibleHeaders = effectiveColumnOrder.filter(header => visibleColumns[header] !== false);
  const manualPins = pinnedColumns?.filter(header => visibleHeaders.includes(header)) ?? [];
  const activeHeaders = [...manualPins, ...visibleHeaders.filter(header => !manualPins.includes(header))];
  const frozenCount = pinnedColumns === undefined ? stickyColumnCount : manualPins.length;
  const inferredWidths = useMemo(() => {
    let cached = inferredWidthsByTable.current.get(storageKey);
    if (!cached) {
      cached = {};
      inferredWidthsByTable.current.set(storageKey, cached);
    }
    return Object.fromEntries(activeHeaders.map(header => {
      if (cached![header] !== undefined) return [header, cached![header]];
      const inferred = inferColumnWidth(header, rows, columnTypes[header]);
      // Freeze automatic widths only after real rows arrive. Filters, sorting,
      // pagination and edits must not make columns jump horizontally.
      if (rows.length) cached![header] = inferred;
      return [header, inferred];
    }));
  }, [activeHeaders, columnTypes, rows, storageKey]);
  const widths = useMemo(() => Object.fromEntries(activeHeaders.map(header => {
    const [key, width] = baseColumnWidth(header);
    // Header pill = palette | title | sort: one line like every other dashboard's pill; only very long titles wrap.
    const title = columnOverrides[header]?.headerLabel || columnLabels[header] || header;
    return [key, onConfigureColumnColor ? Math.max(width, Math.min(320, Array.from(title).length * 8 + 104)) : width];
  })), [activeHeaders, columnTypes, columnWidths, compactDropdownColumnSet, inferredWidths, savedWidths, columnLabels, columnOverrides, onConfigureColumnColor]);
  function baseColumnWidth(header: string): [string, number] {
    const width = savedWidths[header] || columnWidths?.[header] || inferredWidths[header] || 120;
    if (/^style number$/i.test(header.trim())) return [header, Math.max(width, 180)];
    if (compactDropdownColumnSet.has(header)) return [header, Math.max(136, Math.min(width, 152))];
    if (/^assignee$/i.test(header.trim())) return [header, Math.max(136, Math.min(width, 160))];
    if (columnTypes[header] === "dropdown") return [header, Math.min(width, 160)];
    if (/notes?|comment/i.test(header)) return [header, Math.min(width, 200)];
    return [header, /description|details?/i.test(header) ? Math.min(width, 280) : width];
  }
  const hierarchyWidth = hierarchyVisible ? 38 : 0;
  const totalWidth = activeHeaders.reduce((sum, header) => sum + (widths[header] || 120), 0) + hierarchyWidth;
  const productsTemplate = productChrome;
  const selectionVisible = showSelection ?? productsTemplate;
  const selectionColumnWidth = selectionVisible ? (productsTemplate ? 72 : 48) : 0;
  const selectableRows = rowSelectable ? orderedRows.filter(item => rowSelectable(item.row)) : orderedRows;
  const allRowsSelected = selectableRows.length > 0 && selectableRows.every(item => selectedRowIds.includes(item.rowId));
  const stickyColumnOffset = (index: number) => selectionColumnWidth + hierarchyWidth + activeHeaders.slice(0, index).reduce((sum, header) => sum + (widths[header] || 120), 0);
  const numericHeaders = useMemo(() => new Set(activeHeaders.filter(header => {
    if (["integer", "number", "currency", "percentage"].includes(columnTypes[header])) return true;
    if (columnTypes[header] && columnTypes[header] !== "text") return false;
    const values = rows.map(row => (row[header] || "").trim()).filter(Boolean).slice(0, 50);
    return values.length > 0 && values.filter(value => /^[$€£]?[-+]?\d[\d,.%\s]*$/.test(value)).length / values.length >= 0.8;
  })), [activeHeaders, rows, columnTypes]);
  const centeredHeaders = useMemo(() => new Set(activeHeaders.filter(header => {
    if (centerCells) return true;
    const trimmed = header.trim();
    if (/^style(\s*number)?$/i.test(trimmed) || /^(product\s*)?(title|name)$/i.test(trimmed) || /description|notes?|comment|vendor|brand|sku|barcode/i.test(trimmed)) {
      return false;
    }
    return productsTemplate || (
      numericHeaders.has(header)
      || ["boolean", "color", "image", "video", "url", "email", "phone", "date", "datetime"].includes(columnTypes[header])
      || /status|approval|priority|stage|active|published|tags?|labels?|categories|image|photo|video|media|url|link|email|phone|date|time|synced|updated/i.test(header)
    );
  })), [activeHeaders, columnTypes, numericHeaders, productsTemplate, centerCells]);

  const moveColumn = (from: string, to: string) => {
    const next = [...effectiveColumnOrder];
    const fromIndex = next.indexOf(from); const toIndex = next.indexOf(to);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    const [moved] = next.splice(fromIndex, 1); next.splice(toIndex, 0, moved);
    persistLocalPreference(`${storageKey}:column-order`, next);
    window.dispatchEvent(new CustomEvent("custom-page-column-order", { detail: { storageKey, order: next } }));
    if (onColumnOrderChange) onColumnOrderChange(next);
    else setColumnOrder(next);
  };
  const moveRow = (from: string, to: string) => setRowOrder(() => { const next = orderedRows.map(item => item.rowId); const fromIndex = next.indexOf(from); const toIndex = next.indexOf(to); if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return next; const [moved] = next.splice(fromIndex, 1); next.splice(toIndex, 0, moved); persistLocalPreference(`${storageKey}:row-order`, next); return next; });
  const resizeColumn = (event: ReactPointerEvent<HTMLButtonElement>, header: string) => {
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture?.(event.pointerId);
    const startX = event.clientX; const startWidth = widths[header] || 120; let finalWidth = startWidth;
    const move = (pointer: PointerEvent) => { finalWidth = Math.max(60, Math.min(600, startWidth + pointer.clientX - startX)); setSavedWidths(current => ({ ...current, [header]: finalWidth })); };
    const stop = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", stop); setSavedWidths(current => { const next = { ...current, [header]: Math.round(finalWidth) }; persistLocalPreference(`${storageKey}:column-widths`, next); return next; }); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", stop, { once: true });
  };
  const cancelRowOpen = () => {
    if (rowClickTimer.current !== null) window.clearTimeout(rowClickTimer.current);
    rowClickTimer.current = null;
  };
  const scheduleRowOpen = (event: React.MouseEvent<HTMLTableRowElement>, row: Record<string, string>) => {
    if (!onRowClick || (event.target as HTMLElement).closest("button, a, input, select, textarea, summary, details, [data-interactive-cell], .group\\/color, .group\\/emoji, [role='tooltip']")) return;
    cancelRowOpen();
    rowClickTimer.current = window.setTimeout(() => {
      rowClickTimer.current = null;
      onRowClick(row);
    }, 260);
  };

  if (loading) return <div className={`relative isolate min-h-0 ${productsTemplate ? "h-full max-h-[calc(100vh-185px)] [container-type:inline-size]" : "h-[clamp(480px,calc(100dvh-300px),760px)] shrink-0"} overflow-hidden`} aria-label="Loading table data" aria-busy="true">
    <div className={typography === "inventory" ? "[&_table]:text-xs [&_thead]:text-[10px]" : undefined}>
      <table className={productsTemplate ? "w-max min-w-full table-fixed border-separate border-spacing-0 text-xs" : "w-full min-w-full table-fixed border-separate border-spacing-0 text-left text-xs"} style={{ width: Math.max(totalWidth + selectionColumnWidth, 1) }}>
        <colgroup>{selectionVisible && <col style={{ width: selectionColumnWidth }} />}{hierarchyVisible && <col style={{ width: hierarchyWidth }} />}{activeHeaders.map(header => <col key={header} style={{ width: widths[header] }} />)}</colgroup>
        <thead className="bg-dark-bg2 text-[11px] uppercase tracking-wide text-dark-text3 shadow-[0_1px_0_rgb(var(--border))]"><tr>{selectionVisible && <th className="px-2 py-3" style={{ width: selectionColumnWidth }} />}{hierarchyVisible && <th className="w-[38px] px-1 py-3" />}{activeHeaders.map(header => <th key={header} className={`${headerCellClass} font-semibold ${centeredHeaders.has(header) ? "text-center" : "text-left"}`}>{columnOverrides[header]?.headerLabel || columnLabels[header] || header}</th>)}</tr></thead>
        <tbody>{Array.from({ length: 8 }, (_, rowIndex) => <tr key={rowIndex} className={`${productsTemplate ? "h-[60px]" : "h-[68px]"} border-b border-dark-border/60`}>{selectionVisible && <td className="px-2" style={{ width: selectionColumnWidth }}><span className="mx-auto block h-3.5 w-3.5 animate-pulse rounded bg-dark-bg3" /></td>}{hierarchyVisible && <td className="w-[38px] px-1"><span className="mx-auto block h-5 w-5 animate-pulse rounded bg-dark-bg3" /></td>}{activeHeaders.map((header, columnIndex) => <td key={header} className="px-3 py-2"><span className={`block h-3 animate-pulse rounded bg-dark-bg3 ${centeredHeaders.has(header) ? "mx-auto" : ""}`} style={{ width: `${48 + ((rowIndex + columnIndex) % 4) * 12}%`, maxWidth: 120 }} /></td>)}</tr>)}</tbody>
      </table>
    </div>
  </div>;
  if (!activeHeaders.length) return <div className="flex h-48 items-center justify-center text-xs text-dark-text3">No columns selected. Use the Columns menu to restore columns.</div>;

  return <div ref={tableRootRef} className={`relative isolate min-h-0 [container-type:inline-size] ${productsTemplate ? "h-full max-h-[calc(100vh-185px)]" : "h-[clamp(480px,calc(100dvh-300px),760px)] shrink-0"} overflow-auto custom-scrollbar`}>
    <MasterFilterBarMount bar={master.filter.bar} />
    <div className={typography === "inventory" ? "[&_table]:text-xs [&_thead]:text-[10px]" : undefined}>
    <table className={productsTemplate ? "w-max min-w-full table-fixed border-separate border-spacing-0 text-xs" : "w-full min-w-full table-fixed border-separate border-spacing-0 text-left text-xs"} style={{ width: Math.max(totalWidth + selectionColumnWidth, 1) + master.columns.length * MASTER_COLUMN_WIDTH }}>
      <colgroup>{selectionVisible && <col style={{ width: selectionColumnWidth }} />}{hierarchyVisible && <col style={{ width: hierarchyWidth }} />}{activeHeaders.map(header => <col key={header} style={{ width: widths[header] }} />)}{master.columns.map(column => <col key={`master:${column.id}`} style={{ width: MASTER_COLUMN_WIDTH }} />)}</colgroup>
      <thead className={productsTemplate ? "sticky top-0 z-[60] bg-dark-bg2 text-[11px]" : "sticky top-0 z-[80] bg-dark-bg2 text-[11px] uppercase tracking-wide text-dark-text3 shadow-[0_1px_0_rgb(var(--border))]"}>
        <tr className="border-b border-dark-border">
          {selectionVisible && <th className={productsTemplate ? "sticky left-0 top-0 !z-[70] border-b-2 border-r border-dark-border bg-dark-bg2 px-1 py-2 text-center font-medium" : "sticky left-0 top-0 z-[70] border-r border-dark-border bg-dark-bg2 px-2 py-3 text-center"} style={{ width: selectionColumnWidth }}><button type="button" disabled={!onToggleSelectAll || !selectableRows.length} onClick={onToggleSelectAll} className={productsTemplate ? `${PRODUCT_TABLE_HEADER_PILL} inline-flex max-w-full items-center gap-1 disabled:opacity-50` : "inline-flex"} title={allRowsSelected ? "Unselect all rows" : "Select all rows"}>{productsTemplate ? <><span>Edit</span><ChevronDown size={11} /></> : <input type="checkbox" checked={allRowsSelected} readOnly className="pointer-events-none h-3.5 w-3.5 accent-indigo-500" />}</button></th>}
          {hierarchyVisible && <th className="sticky top-0 z-[70] w-[38px] border-r border-dark-border bg-dark-bg2 px-1 py-3" style={{ left: selectionColumnWidth }} aria-label="Expand rows" />}
          {activeHeaders.map(header => {
            const isSorted = sortCol === header;
            const index = activeHeaders.indexOf(header);
            const stickyColumn = index < frozenCount;
            const colOverride = columnOverrides[header];
            const isCentered = centeredHeaders.has(header);
            const label = columnOverrides[header]?.headerLabel || columnLabels[header] || header;
            return <th key={header} draggable onDragStart={event => { event.dataTransfer.setData("text/plain", header); event.dataTransfer.effectAllowed = "move"; }} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); moveColumn(event.dataTransfer.getData("text/plain"), header); }} className={`group/header ${stickyColumn ? "sticky !z-[70] border-r border-dark-border bg-dark-bg2" : "relative"} ${headerCellClass} ${isCentered || onConfigureColumnColor ? "text-center" : "!text-left"}`} style={{ width: widths[header], ...(stickyColumn ? { position: "sticky", left: stickyColumnOffset(index), boxShadow: index === frozenCount - 1 ? "-4px 0 0 0 rgb(var(--bg2)), 6px 0 8px -6px rgba(0,0,0,0.30)" : "-1px 0 0 rgb(var(--border))", transform: "translateZ(0)" } : {}) }}>
              <div className={`flex gap-1 ${onConfigureColumnColor || isCentered ? "items-center justify-center" : "items-center justify-start"}`}>
              <button type="button" onClick={() => onSort?.(header)} disabled={!onSort && !onConfigureColumnColor} className={`${productsTemplate || useHeaderPills ? PRODUCT_TABLE_HEADER_PILL : "inline-flex max-w-full font-semibold uppercase"} ${onConfigureColumnColor ? "max-w-full !whitespace-normal text-center" : ""} items-center gap-1 ${isCentered || onConfigureColumnColor ? "mx-auto justify-center" : "justify-start"} ${colOverride?.color ? "rounded-md px-2 py-0.5 border" : ""}`} style={colOverride?.color ? { backgroundColor: `${colOverride.color}35`, borderColor: `${colOverride.color}70` } : undefined} title={onSort ? `Sort by ${label}` : label}>
                {onConfigureColumnColor && <span role="button" tabIndex={0} draggable={false} className="tc-seg"
                  aria-label={`Change colors for ${label}`} title={`Change colors for ${label}`}
                  onPointerDown={event => event.stopPropagation()}
                  onClick={event => { event.stopPropagation(); event.preventDefault(); onConfigureColumnColor(header); }}
                  onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); onConfigureColumnColor(header); } }}>
                  <Palette size={10} aria-hidden />
                </span>}
                {colOverride?.emoji && <span className="inline-flex w-4 h-4 items-center justify-center text-xs normal-case shrink-0"><ColumnHeaderEmoji emoji={colOverride.emoji} /></span>}
                <span className={productsTemplate || useHeaderPills ? "min-w-0 whitespace-normal" : "line-clamp-2"}>{label}</span>
                {onSort && (isSorted ? sortDir === "desc" ? <ArrowDown size={12} className="shrink-0" /> : <ArrowUp size={12} className="shrink-0" /> : <ArrowUpDown size={12} className="shrink-0 opacity-40 transition-opacity duration-150 group-hover/header:opacity-60" />)}
              </button>
              </div>
              {colOverride?.color && <span className="absolute bottom-0 left-0 right-0 h-[2px]" style={{ backgroundColor: colOverride.color }} />}
              <button type="button" draggable={false} aria-label={`Resize ${label}`} title="Drag to resize" onPointerDown={event => resizeColumn(event, header)} className={`absolute ${header === activeHeaders[activeHeaders.length - 1] ? "right-0" : "-right-1"} top-0 z-20 h-full w-3 touch-none cursor-col-resize opacity-0 hover:opacity-100 focus:opacity-100`}><span className="mx-auto block h-full w-px bg-indigo-400/70" /></button>
            </th>;
          })}
          {master.columns.map(column => <th key={`master:${column.id}`} data-master-col={column.id} title="Added on Master Template" className={`${headerCellClass} text-center`} style={{ width: MASTER_COLUMN_WIDTH }}><span className={PRODUCT_TABLE_HEADER_PILL}>{column.label}</span></th>)}
        </tr>
      </thead>
      <tbody>
        {!orderedRows.length ? <tr><td colSpan={activeHeaders.length + (selectionVisible ? 1 : 0) + (hierarchyVisible ? 1 : 0)} className="p-0 text-dark-text3"><div className="sticky left-0 w-[100cqi] px-4 py-16 text-center">No records found matching current filters.</div></td></tr> : orderedRows.map(({ row, rowId }) => {
          const depth = Math.max(0, rowDepth?.(row) || 0);
          const expandable = Boolean(rowExpandable?.(row));
          const expanded = expandable && Boolean(rowExpanded?.(row));
          return <React.Fragment key={rowId}><tr draggable={!hierarchyVisible} onClick={event => scheduleRowOpen(event, row)} onDoubleClick={cancelRowOpen} onDragStart={event => { if (hierarchyVisible) return; cancelRowOpen(); event.dataTransfer.setData("application/x-custom-page-row", rowId); event.dataTransfer.effectAllowed = "move"; }} onDragOver={event => { if (!hierarchyVisible && event.dataTransfer.types.includes("application/x-custom-page-row")) event.preventDefault(); }} onDrop={event => { if (hierarchyVisible) return; const from = event.dataTransfer.getData("application/x-custom-page-row"); if (from) { event.preventDefault(); moveRow(from, rowId); } }} className={`group/row ${productsTemplate ? "h-[60px]" : "h-[68px]"} border-b border-dark-border/60 hover:bg-dark-bg3/40 ${depth ? "bg-dark-bg3/20" : ""} ${onRowClick ? "cursor-pointer" : ""} ${expanded && renderExpandedRow ? "bg-dark-bg3/20" : ""}`}>
            {selectionVisible && <td onClick={event => { event.stopPropagation(); if (!rowSelectable || rowSelectable(row)) onToggleSelectRow?.(rowId); }} className={`sticky left-0 z-30 border-r border-dark-border bg-dark-bg2 px-2 text-center ${!rowSelectable || rowSelectable(row) ? "cursor-pointer" : "cursor-default"}`} style={{ width: selectionColumnWidth }}>{(!rowSelectable || rowSelectable(row)) && <input type="checkbox" checked={selectedRowIds.includes(rowId)} readOnly tabIndex={-1} className="pointer-events-none h-3.5 w-3.5 accent-indigo-500" />}</td>}
            {hierarchyVisible && <td className="sticky z-30 w-[38px] border-r border-dark-border bg-dark-bg2 px-1 text-center" style={{ left: selectionColumnWidth }}><div className="flex items-center justify-center" style={{ paddingLeft: depth * 8 }}>{expandable && <button type="button" onClick={event => { event.stopPropagation(); cancelRowOpen(); onToggleRowExpanded?.(row); }} className="grid h-7 w-7 place-items-center rounded-md border border-indigo-500/25 bg-indigo-500/10 text-indigo-300 transition-colors hover:bg-indigo-500/20" aria-label={expanded ? "Collapse child rows" : "Expand child rows"} title={expanded ? "Collapse" : "Expand"}>{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>}</div></td>}
            {activeHeaders.map((header, index) => {
              const cellKey = `${rowId}\u0000${header}`;
              const productStyleCell = productsTemplate && ["style number", "style"].includes(header.trim().toLocaleLowerCase());
              const cellEditable = editable && !readOnlyColumns.includes(header) && !productStyleCell;
              const editing = cellEditable && editingCell === cellKey;
              const cellValue = row[header] || "";
              const cellMedia = mediaKind(cellValue, header, columnTypes[header]);
              const cellHasPopover = multiValueItems(row[header] || "").length > 1
                || (!productsTemplate && header.trim().toLocaleLowerCase() === "image alt");
              const longTextPreview = scrollLongCells
                && !cellMedia
                && !/status|order\s*#|assignee|date|email|phone|url|link/i.test(header)
                && !["dropdown", "boolean", "emoji", "color", "integer", "number", "currency", "percentage", "date", "datetime", "url", "image", "video", "email", "phone"].includes(columnTypes[header] || "text")
                && (cellValue.length > 48 || /[\r\n]/.test(cellValue));
              const scrollableLongCell = scrollLongCells && !longTextPreview && (cellValue.length > 60 || /[\r\n]/.test(cellValue));
              const stickyColumn = index < frozenCount;
              const centeredCell = centeredHeaders.has(header);
              const suppressNativeTitle = longTextPreview || cellHasPopover || (productsTemplate && (Boolean(cellMedia) || columnTypes[header] === "url" || /price|retail|wholesale|cost|amount|url|link/i.test(header)));
              const customInlineCell = cellEditable && inlineEditColumnSet.has(header);
              const compactDropdown = compactDropdownColumnSet.has(header);
              const showInteractiveEditor = cellEditable && (!editOnDoubleClickOnly || editing);
              const columnHasValue = columnsWithValues.has(header);
              const dropdownOptions: ComboOption[] = [
                ...(showDropdownClearOption ? [{ value: "", label: "Clear value" }] : []),
                ...(emojiOptions[header] || []).map(option => ({ value: option, label: option, removable: customInlineCell || (removableDropdownOptions[header] || []).some(value => value.toLocaleLowerCase() === option.toLocaleLowerCase()) })),
              ];
              const dropdownValue = (row[header] || "") && !(emojiOptions[header] || []).includes(row[header] || "") ? "" : row[header] || "";
              const standardEditableCell = cellEditable && !customInlineCell && !["boolean", "emoji", "color", "dropdown"].includes(columnTypes[header] || "text");
              const dropdownDisplayValue = cellValue || (/status/i.test(header) ? "Not Started" : "—");
              // Every template shows dates as "Oct 13, 2026"; the raw value stays for editing and sorting.
              const freshnessColumn = /^last\s+(?:synced|updated)(?:\s*\/\s*updated)?$/i.test(header.trim()) || /^last\s+synced\s*\/\s*updated$/i.test(header.trim());
              const shownValue = freshnessColumn
                ? formatTimestamp(cellValue)
                : (["date", "datetime"].includes(columnTypes[header] || "") || /date|deadline/i.test(header))
                  ? formatTemplateDate(cellValue)
                  : cellValue;
              const colOverride = resolveColumnColors(columnOverrides[header], cellValue);
              let displayedCellValue = longTextPreview
                ? <LongTextCell value={cellValue} header={header} previewLeft={index === activeHeaders.length - 1} />
                : renderCell?.(shownValue, header, row) ?? renderCellContent(shownValue, header, index === activeHeaders.length - 1, columnTypes[header], productsTemplate, (row as any)?._cell_tones?.[header], showFullCellContent);
              const pillFill = colOverride?.pillColor || colOverride?.color;
              const fillText = pillFill && /^#[0-9a-f]{6}$/i.test(pillFill)
                ? (parseInt(pillFill.slice(1, 3), 16) * 0.299 + parseInt(pillFill.slice(3, 5), 16) * 0.587 + parseInt(pillFill.slice(5, 7), 16) * 0.114 > 160 ? "#17243E" : "#FFFFFF")
                : undefined;
              if ((pillFill || colOverride?.emoji) && !cellMedia && !longTextPreview) {
                displayedCellValue = <span className={`inline-flex max-w-full items-center gap-1.5 ${pillFill ? "custom-column-pill table-value-pill" : ""}`} style={pillFill ? { backgroundColor: pillFill, borderColor: pillFill } : undefined}>
                  {colOverride?.emoji && <span className="shrink-0"><ColumnHeaderEmoji emoji={colOverride.emoji} /></span>}
                  {displayedCellValue}
                </span>;
              }
              return <td key={header} onClickCapture={event => {
                if (cellEditable && (columnTypes[header] === "color" || columnTypes[header] === "emoji")) {
                  cancelRowOpen();
                  return;
                }
                if (!productsTemplate || editOnDoubleClickOnly || productStyleCell || editing || !standardEditableCell) return;
                event.preventDefault();
                event.stopPropagation();
                cancelRowOpen();
                setEditingCell(cellKey);
              }} onClick={event => {
                if (cellEditable && (columnTypes[header] === "color" || columnTypes[header] === "emoji")) {
                  event.stopPropagation();
                  cancelRowOpen();
                  return;
                }
                if (onCellClick?.(header, row)) { event.stopPropagation(); cancelRowOpen(); }
                if (productsTemplate && cellEditable && !productStyleCell && !editOnDoubleClickOnly) {
                  event.stopPropagation();
                  cancelRowOpen();
                  if (standardEditableCell && !editing) setEditingCell(cellKey);
                }
              }} className={`relative overflow-visible px-3 py-2 ${colOverride?.textColor || fillText ? "custom-column-text" : ""} ${pillFill ? "custom-column-background" : ""} ${numericHeaders.has(header) ? `font-semibold ${numericTextClass(header)}` : index === 0 ? "font-semibold text-dark-text" : "text-dark-text2"} ${centeredCell ? "text-center" : "text-left"} ${stickyColumn ? "sticky z-20 border-r border-dark-border bg-dark-bg2" : ""}`} style={{ "--column-text-color": colOverride?.textColor || fillText, "--column-pill-color": pillFill, width: widths[header], ...(stickyColumn ? { position: "sticky", left: stickyColumnOffset(index), boxShadow: index === frozenCount - 1 ? "-4px 0 0 0 rgb(var(--bg2)), 6px 0 8px -6px rgba(0,0,0,0.30)" : "-1px 0 0 rgb(var(--border))", transform: "translateZ(0)" } : {}) } as React.CSSProperties} title={suppressCellTooltips || suppressNativeTitle || customInlineCell ? undefined : cellValue}>
                {index === 0 && newRowIds.includes(rowId) && <span className="absolute left-0.5 top-1 rounded bg-indigo-500/15 px-1 text-[8px] font-bold text-indigo-300">New</span>}
                {columnTypes[header] === "boolean" && header.trim().toLocaleLowerCase() === "image alt available"
                  ? <AvailabilityStatus available={row._cell_tones?.[header] ? row._cell_tones[header] === "green" : (/^(true|yes|1|available)$/i.test(String(row[header] || "")) || row[header] === true)} />
                  : columnTypes[header] === "color" && showInteractiveEditor
                    ? <ColorCell value={row[header] || ""} previewLeft={index === activeHeaders.length - 1} onChange={value => { onCellChange?.(rowId, header, value); if (editOnDoubleClickOnly) setEditingCell(""); }} onApplyColumn={customInlineCell && onApplyColumn ? (chosenColor) => onApplyColumn(header, chosenColor || row[header]) : undefined} onClearColumn={customInlineCell && onClearColumn && columnHasValue ? () => onClearColumn(header) : undefined} />
                  : columnTypes[header] === "emoji" && showInteractiveEditor
                    ? <EmojiCell value={row[header] || ""} previewLeft={index === activeHeaders.length - 1} onChange={value => { onCellChange?.(rowId, header, value); if (editOnDoubleClickOnly) setEditingCell(""); }} onApplyColumn={customInlineCell && onApplyColumn && row[header] ? () => onApplyColumn(header, row[header]) : undefined} onClearColumn={customInlineCell && onClearColumn && columnHasValue ? () => onClearColumn(header) : undefined} />
                    : columnTypes[header] === "dropdown" && showInteractiveEditor
                      ? <div onClick={event => { event.stopPropagation(); cancelRowOpen(); }} onDoubleClick={event => event.stopPropagation()}><AddableCombo portal portalWidth={compactDropdown ? 172 : dropdownMenuWidth} searchable={!compactDropdown} preferCreateOnEnter confirmDelete={!customInlineCell} openOnMount={editOnDoubleClickOnly} onClose={editOnDoubleClickOnly ? () => setEditingCell("") : undefined} value={dropdownValue} options={dropdownOptions} placeholder={compactDropdown ? "Select…" : "Select or add…"} searchPlaceholder={`Search or add ${header.toLocaleLowerCase()}…`} triggerClass="input-field h-8 w-full min-w-0 px-2 text-[11px]" onChange={value => { onCellChange?.(rowId, header, value); if (editOnDoubleClickOnly) setEditingCell(""); }} onCreate={customInlineCell && onCreateDropdownOption ? value => onCreateDropdownOption(header, value) : undefined} onDelete={onDeleteDropdownOption ? option => onDeleteDropdownOption(header, option.value) : undefined} onApplyAll={customInlineCell && onApplyColumn && dropdownValue ? () => onApplyColumn(header, dropdownValue) : undefined} onClearAll={customInlineCell && onClearColumn && columnHasValue ? () => onClearColumn(header) : undefined} /></div>
                      : customInlineCell && showInteractiveEditor
                        ? <EditableValueCell value={row[header] || ""} type={columnTypes[header] || "text"} header={header} previewLeft={index === activeHeaders.length - 1} columnHasValue={columnHasValue} onChange={value => onCellChange?.(rowId, header, value)} onApplyColumn={onApplyColumn && row[header] ? () => onApplyColumn(header, row[header]) : undefined} onClearColumn={onClearColumn && columnHasValue ? () => onClearColumn(header) : undefined} />
                        : columnTypes[header] === "boolean" && showInteractiveEditor
                          ? <CheckboxCell checked={/^(true|yes|1)$/i.test(row[header] || "")} onChange={() => { onCellChange?.(rowId, header, /^(true|yes|1)$/i.test(row[header] || "") ? "false" : "true"); if (editOnDoubleClickOnly) setEditingCell(""); }} />
                          : editing
                            ? scrollLongCells && !["integer", "number", "date", "datetime", "url", "image", "video", "email", "phone"].includes(columnTypes[header] || "text")
                              ? <textarea autoFocus value={row[header] || ""} onClick={event => event.stopPropagation()} onBlur={() => setEditingCell("")} onChange={event => onCellChange?.(rowId, header, event.target.value)} className={`input-field min-h-24 max-h-48 w-full min-w-0 resize-y px-2 py-2 text-[11px] leading-5 ${centeredCell ? "text-center" : ""}`} />
                              : <input autoFocus type={["integer", "number"].includes(columnTypes[header]) ? "number" : columnTypes[header] === "date" ? "date" : columnTypes[header] === "datetime" ? "datetime-local" : ["url", "image", "video"].includes(columnTypes[header]) ? "url" : columnTypes[header] === "email" ? "email" : columnTypes[header] === "phone" ? "tel" : "text"} step={columnTypes[header] === "number" ? "any" : undefined} value={row[header] || ""} onClick={event => event.stopPropagation()} onBlur={() => setEditingCell("")} onChange={event => onCellChange?.(rowId, header, event.target.value)} className={`input-field h-8 w-full min-w-0 px-2 text-[11px] ${centeredCell ? "text-center" : ""}`} />
                            : <div data-cell-value role={cellEditable ? "button" : undefined} tabIndex={cellEditable ? 0 : undefined} onKeyDown={event => { if ((event.key === "Enter" || event.key === " ") && cellEditable) { event.preventDefault(); event.stopPropagation(); cancelRowOpen(); setEditingCell(cellKey); } }} onClick={event => { if (cellEditable && editOnDoubleClickOnly && columnTypes[header] === "dropdown") { event.preventDefault(); event.stopPropagation(); cancelRowOpen(); setEditingCell(cellKey); } }} onDoubleClick={event => { event.stopPropagation(); cancelRowOpen(); if (cellEditable) setEditingCell(cellKey); }} className={`${cellMedia || longTextPreview ? "overflow-visible" : showFullCellContent ? "overflow-visible whitespace-pre-wrap break-words leading-5" : (cellHasPopover && !scrollableLongCell) ? "overflow-visible" : scrollableLongCell ? "max-h-24 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words pr-1 leading-5 custom-scrollbar" : "max-h-11 overflow-hidden"} ${centeredCell ? "text-center" : "text-left"}`}>{editOnDoubleClickOnly && cellEditable && columnTypes[header] === "dropdown" ? <span className={`inline-flex min-h-8 w-full min-w-0 items-center justify-between gap-2 rounded-lg border px-2 text-left ${colOverride?.color ? "text-slate-900 dark:text-dark-text font-semibold" : "border-dark-border bg-dark-bg3"}`} style={colOverride?.color ? { backgroundColor: `${colOverride.color}45`, border: `1px solid ${colOverride.color}80` } : undefined}><span className="inline-flex items-center gap-1.5 min-w-0 truncate">{colOverride?.emoji && <span className="inline-flex w-5 h-5 items-center justify-center text-xs shrink-0 leading-none select-none"><ColumnHeaderEmoji emoji={colOverride.emoji} /></span>}<span className="min-w-0 truncate whitespace-nowrap">{dropdownDisplayValue}</span></span><ChevronDown size={12} className="shrink-0 text-dark-text3" /></span> : displayedCellValue}</div>}
              </td>;
            })}
            {/* Master Template columns. A row without a saved id cannot keep a value, so it stays empty. */}
            {master.columns.map(column => <td key={`master:${column.id}`} data-master-col={column.id} className="border-b border-dark-border/60 px-2 py-1 text-center align-middle" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
              {row._row_id ? <MasterColumnCell column={column} rowId={rowId} value={master.values[rowId]?.[column.id] || ""} canEdit={master.canEdit} onSave={master.setValue} onOptions={master.setOptions} /> : <span className="text-xs text-dark-text3">—</span>}
            </td>)}
            {master.filter.bar && row._row_id ? <MasterRowFilterMarker hide={master.filter.active && !master.filter.matches(rowId)} /> : null}
          </tr>{expanded && renderExpandedRow && <tr className="border-b border-dark-border/70 bg-dark-bg3/15"><td colSpan={activeHeaders.length + (selectionVisible ? 1 : 0) + (hierarchyVisible ? 1 : 0)} className="p-0">{renderExpandedRow(row)}</td></tr>}</React.Fragment>;
        })}
        {editable && onAddRow && <tr><td colSpan={activeHeaders.length + (selectionVisible ? 1 : 0) + (hierarchyVisible ? 1 : 0)} className="border-b border-dark-border px-3 py-2"><button type="button" onClick={onAddRow} className="flex h-9 w-full items-center justify-center gap-2 rounded-md border border-dashed border-indigo-500/35 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/10"><span className="text-xs">+</span>Add row below</button></td></tr>}
      </tbody>
    </table>
    </div>
  </div>;
};
