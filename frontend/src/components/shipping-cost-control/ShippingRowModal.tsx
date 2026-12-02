import { ProductPopupHeader, ProductPopupTabs, ProductTabIcon } from "../products/ProductPopupHeader";
import { masterPopupTabFor, useLinkedMasterLook } from "../../lib/masterShared";
import { OpsTabs } from "../operations/workspacePresentation";
import { useDialogAppearance } from "../ui/DialogAppearance";
import { CustomDropdown } from "../ui/CustomDropdown";
import { SheetTagsPanel, type SheetTagCategory, type SheetTagCatalog } from "../SheetTagsPanel";
import { TagSheetNote } from "../TagSheetNote";
import { WorkspaceRecordSkeleton } from "../loading/SopWorkspaceSkeletons";
import { SkBlock } from "../ui/SkeletonPrimitives";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PageOverlay } from "../ui/PageOverlay";
import { Activity, BarChart3, Building2, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, CircleDot, ClipboardList, Columns2, Copy, Database, ExternalLink, Eye, Focus, GitCompareArrows, Globe2, Grid2X2, GripVertical, Hash, Image as ImageIcon, LayoutGrid, Link2, ListPlus, Mail, MapPin, Maximize2, Minimize2, Move, NotebookText, Paperclip, Pencil, Phone, Plus, RotateCcw, Rows3, Save, SlidersHorizontal, Sparkles, TableProperties, Tags, Trash2, Type, Upload, UserRound, Video, X } from "lucide-react";
import { api } from "../../lib/api";
import { RecordHeaderImage } from "../data-workspace/RecordHeaderImage";
import { taskApi, type DirectoryUser, type Task } from "../../store/taskTrackerApi";
import type { WorkOrderOut } from "../../types/workOrders";
import { deletePanelMedia, mediaSrc, panelMediaId, uploadPanelMedia } from "../panel/mediaShared";
import WorkOrderKanban from "../workorders/WorkOrderKanban";
import WorkOrderDetail from "../workorders/WorkOrderDetail";
import CollectionWorkOrderModal from "../workorders/CollectionWorkOrderModal";
import type { ColumnColorRule, RowModalContentCustomization, RowModalTabCustomization, RowModalTabKind, RowModalTabLayout } from "../../features/dashboardCustomization";
import { RESIZE_HANDLES, useResizableDialog } from "../customer-master/useResizableDialog";
import { fitInfoCards, packInfoCards } from "../../lib/infoCardPacking";

type SheetRow = Record<string, string>;
type ContentValue = Record<string, any>;
export type RowModalInfoCardSize = { width: number; height: number };
export type RowModalInfoCardPosition = { x: number; y: number };
type RowModalInfoCardContent = ReactNode | ((actions: ReactNode, resizeHandle: ReactNode) => ReactNode);
export type RowModalInfoLayoutController = {
  headers: string[];
  availableHeaders: string[];
  sizes: Record<string, RowModalInfoCardSize>;
  positions?: Record<string, RowModalInfoCardPosition>;
  canConfigure: boolean;
  setHeaders?: (headers: string[]) => Promise<unknown> | unknown;
  setSizes?: (sizes: Record<string, RowModalInfoCardSize>) => Promise<unknown> | unknown;
  setPositions?: (positions: Record<string, RowModalInfoCardPosition>) => Promise<unknown> | unknown;
};
export type RowModalInfoCardItem = {
  id: string;
  label: string;
  content: RowModalInfoCardContent;
  defaultSize?: RowModalInfoCardSize;
  className?: string;
};
type Choice = { kind: RowModalTabKind; label: string; description: string; icon: typeof Type };
type PickerOption = { value: string; label: string; description?: string };
type TagBoardItem = { id: string; label: string; selected: boolean };
type TagBoardCategory = { id: string; name: string; tags: TagBoardItem[] };

function toolTileTone(kind: string, selected: boolean) {
  if (kind === "tags") return selected ? "border-teal-400 bg-teal-50 text-teal-800 ring-1 ring-teal-300/60 dark:bg-teal-500/15 dark:text-teal-200" : "border-teal-200 bg-teal-50/60 text-teal-800 hover:border-teal-400 dark:border-teal-500/25 dark:bg-teal-500/5 dark:text-teal-200";
  if (kind === "analytics") return selected ? "border-violet-400 bg-violet-50 text-violet-800 ring-1 ring-violet-300/60 dark:bg-violet-500/15 dark:text-violet-200" : "border-violet-200 bg-violet-50/60 text-violet-800 hover:border-violet-400 dark:border-violet-500/25 dark:bg-violet-500/5 dark:text-violet-200";
  if (kind === "notes") return selected ? "border-amber-400 bg-amber-50 text-amber-800 ring-1 ring-amber-300/60 dark:bg-amber-500/15 dark:text-amber-200" : "border-amber-200 bg-amber-50/60 text-amber-800 hover:border-amber-400 dark:border-amber-500/25 dark:bg-amber-500/5 dark:text-amber-200";
  return selected ? "border-cyan-400 bg-cyan-50 text-cyan-800 ring-1 ring-cyan-300/60 dark:bg-cyan-500/15 dark:text-cyan-200" : "border-cyan-200 bg-cyan-50/60 text-cyan-800 hover:border-cyan-400 dark:border-cyan-500/25 dark:bg-cyan-500/5 dark:text-cyan-200";
}

function toolIconTone(kind: string) {
  if (kind === "tags") return "bg-teal-100 text-teal-700 dark:bg-teal-500/20 dark:text-teal-300";
  if (kind === "analytics") return "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300";
  if (kind === "notes") return "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300";
  return "bg-cyan-100 text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-300";
}

function ModalPicker({ value, options, placeholder, onChange, autoOpen = false, openDownwards = false, maxMenuHeight = 256 }: { value: string; options: PickerOption[]; placeholder: string; onChange: (value: string) => void; autoOpen?: boolean; openDownwards?: boolean; maxMenuHeight?: number }) {
  const [open, setOpen] = useState(autoOpen);
  const [menuPosition, setMenuPosition] = useState({ left: 0, top: 0, width: 0, maxHeight: 256 });
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const selected = options.find(option => option.value === value);
  useEffect(() => {
    if (!open) return;
    const positionMenu = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      const below = window.innerHeight - rect.bottom - 16;
      const above = rect.top - 16;
      const openAbove = !openDownwards && below < 190 && above > below;
      const maxHeight = Math.max(120, Math.min(maxMenuHeight, openAbove ? above - 8 : below - 8));
      setMenuPosition({ left: rect.left, top: openAbove ? Math.max(8, rect.top - maxHeight - 4) : rect.bottom + 4, width: rect.width, maxHeight });
    };
    const closeOutside = (event: PointerEvent) => { const target = event.target as Node; if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false); };
    positionMenu();
    document.addEventListener("pointerdown", closeOutside);
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    return () => { document.removeEventListener("pointerdown", closeOutside); window.removeEventListener("resize", positionMenu); window.removeEventListener("scroll", positionMenu, true); };
  }, [maxMenuHeight, open, openDownwards]);
  return <div ref={rootRef} className="relative"><button type="button" onClick={() => setOpen(current => !current)} className={`flex h-8 w-full items-center justify-between gap-3 rounded-lg border bg-white px-2.5 text-left text-xs font-semibold text-slate-800 transition-colors dark:bg-dark-bg2 dark:text-dark-text2 ${open ? "border-indigo-500 ring-2 ring-indigo-500/15" : "border-slate-200 hover:border-indigo-400 dark:border-dark-border dark:hover:border-indigo-500/40"}`}><span className={selected ? "truncate" : "truncate text-slate-400 dark:text-dark-text3"}>{selected?.label || placeholder}</span><ChevronDown size={13} className={`shrink-0 text-slate-400 transition-transform dark:text-dark-text3 ${open ? "rotate-180" : ""}`} /></button>{open && createPortal(<div ref={menuRef} onMouseDown={event => event.stopPropagation()} className="fixed z-[10200] overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-dark-border dark:bg-dark-bg2" style={{ left: menuPosition.left, top: menuPosition.top, width: menuPosition.width, maxHeight: menuPosition.maxHeight, visibility: menuPosition.width ? "visible" : "hidden" }}>{options.map(option => <button key={option.value} type="button" onClick={() => { onChange(option.value); setOpen(false); }} className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${value === option.value ? "bg-indigo-50 font-bold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300" : "text-slate-700 hover:bg-slate-100 dark:text-dark-text2 dark:hover:bg-dark-bg3"}`}><span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${value === option.value ? "border-indigo-500 bg-indigo-500 text-white" : "border-slate-300 dark:border-dark-border"}`}>{value === option.value && <Check size={10} />}</span><span className="min-w-0"><span className="block truncate">{option.label}</span>{option.description && <span className="block truncate text-[9px] text-slate-400 dark:text-dark-text3">{option.description}</span>}</span></button>)}</div>, document.body)}</div>;
}

function ModalMultiPicker({ values, options, placeholder, onChange }: { values: string[]; options: PickerOption[]; placeholder: string; onChange: (values: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ left: 0, top: 0, width: 0, maxHeight: 256 });
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const positionMenu = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      const below = window.innerHeight - rect.bottom - 16;
      const above = rect.top - 16;
      const openAbove = below < 190 && above > below;
      const maxHeight = Math.max(140, Math.min(320, openAbove ? above - 8 : below - 8));
      setMenuPosition({ left: rect.left, top: openAbove ? Math.max(8, rect.top - maxHeight - 4) : rect.bottom + 4, width: rect.width, maxHeight });
    };
    const closeOutside = (event: PointerEvent) => { const target = event.target as Node; if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false); };
    positionMenu();
    document.addEventListener("pointerdown", closeOutside);
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    return () => { document.removeEventListener("pointerdown", closeOutside); window.removeEventListener("resize", positionMenu); window.removeEventListener("scroll", positionMenu, true); };
  }, [open]);
  return placeholder.startsWith("Choose Task") ? <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">{options.map(option => { const selected = values.includes(option.value); const Icon = choices.find(choice => choice.kind === option.value)?.icon || LayoutGrid; return <button key={option.value} type="button" onClick={() => onChange(selected ? values.filter(item => item !== option.value) : [...values, option.value])} className={`group relative aspect-square min-h-24 rounded-xl border p-3 text-left transition-all ${toolTileTone(option.value, selected)}`}><span className={`grid h-9 w-9 place-items-center rounded-lg ${toolIconTone(option.value)}`}><Icon size={17} /></span><span className="mt-3 block text-[11px] font-bold leading-tight">{option.label}</span>{option.description && <span className="mt-1 line-clamp-2 text-[9px] leading-3 text-slate-500 dark:text-dark-text3">{option.description}</span>}{selected && <span className={`absolute right-2 top-2 grid h-5 w-5 place-items-center rounded-full shadow-sm ${toolIconTone(option.value)}`}><Check size={11} /></span>}</button>; })}</div> : <div ref={rootRef} className="relative"><button type="button" onClick={() => setOpen(current => !current)} className={`flex min-h-10 w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors ${open ? "border-indigo-500 bg-dark-bg3" : "border-dark-border bg-dark-bg2 hover:border-indigo-500/40"}`}><span className={values.length ? "truncate" : "truncate text-dark-text3"}>{values.length ? `${values.length} item${values.length === 1 ? "" : "s"} selected` : placeholder}</span><ChevronDown size={14} className={`shrink-0 text-dark-text3 transition-transform ${open ? "rotate-180" : ""}`} /></button>{open && createPortal(<div ref={menuRef} onMouseDown={event => event.stopPropagation()} className="fixed z-[10200] overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-1.5 shadow-2xl shadow-black/50" style={{ left: menuPosition.left, top: menuPosition.top, width: menuPosition.width, maxHeight: menuPosition.maxHeight }}>{options.map(option => { const selected = values.includes(option.value); return <button key={option.value} type="button" onClick={() => onChange(selected ? values.filter(item => item !== option.value) : [...values, option.value])} className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-dark-bg3 ${selected ? "bg-indigo-500/10 text-indigo-300" : "text-dark-text2"}`}><span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${selected ? "border-indigo-500 bg-indigo-500 text-white" : "border-dark-border"}`}>{selected && <Check size={10} />}</span><span className="min-w-0"><span className="block truncate text-xs font-semibold">{option.label}</span>{option.description && <span className="block truncate text-[9px] text-dark-text3">{option.description}</span>}</span></button>; })}</div>, document.body)}</div>;
}

const choices: Choice[] = [
  { kind: "field", label: "Sheet field", description: "Connected worksheet cell", icon: TableProperties },
  { kind: "details", label: "Details", description: "Show all Sheet fields", icon: LayoutGrid },
  { kind: "text", label: "Text", description: "Short editable text", icon: Type },
  { kind: "number", label: "Numeric", description: "Editable numeric value", icon: Hash },
  { kind: "url", label: "URL", description: "Save and open a link", icon: Link2 },
  { kind: "tags", label: "Tags", description: "Add and remove tags", icon: Tags },
  { kind: "notes", label: "Notes", description: "Long-form editable notes", icon: NotebookText },
  { kind: "status", label: "Status", description: "Track a row status", icon: Activity },
  { kind: "metric", label: "Metric", description: "Store a highlighted KPI", icon: Hash },
  { kind: "analytics", label: "Analytics", description: "Visualize numeric progress", icon: BarChart3 },
  { kind: "task", label: "Tracker", description: "Create a working checklist", icon: ClipboardList },
  { kind: "comparison", label: "Comparison", description: "Compare two values", icon: GitCompareArrows },
  { kind: "attachment", label: "Attachments", description: "Save multiple file links", icon: Paperclip },
];
const selectableToolKinds = new Set<RowModalTabKind>(["tags", "analytics", "notes", "task"]);
const tabLayouts: Array<{ id: RowModalTabLayout; label: string; icon: typeof LayoutGrid }> = [
  { id: "compact", label: "Compact", icon: Minimize2 },
  { id: "studio", label: "Studio Flow", icon: Rows3 },
  { id: "balanced", label: "Balanced", icon: Grid2X2 },
  { id: "spotlight", label: "Spotlight", icon: Focus },
  { id: "grid", label: "Grid", icon: LayoutGrid },
];

const choiceFor = (kind: RowModalTabKind) => choices.find(choice => choice.kind === kind) || choices[0];
const parseChartNumber = (value: unknown) => {
  const text = String(value ?? "").trim();
  if (!text) return Number.NaN;
  const percent = text.includes("%");
  const parsed = Number(text.replace(/[,$%£€₹\s()]/g, ""));
  return Number.isFinite(parsed) ? (percent ? parsed / 100 : parsed) : Number.NaN;
};
const numericValueForOverview = (value: string) => /^-?[\d,.]+%?$/.test(value.trim());
const iconForField = (header: string, value: string) => {
  const key = header.toLowerCase();
  if (/email|e-mail/.test(key)) return Mail;
  if (/phone|mobile|telephone|contact/.test(key)) return Phone;
  if (/address|city|state|country|location|zip|postal/.test(key)) return MapPin;
  if (/date|created|updated|since|deadline|due/.test(key)) return CalendarDays;
  if (/company|business|store|vendor|brand/.test(key)) return Building2;
  if (/customer|user|owner|assignee|name|person/.test(key)) return UserRound;
  if (/status|priority|stage|type|category/.test(key)) return CircleDot;
  if (/url|website|web|domain|link/.test(key) || /^(https?:\/\/|www\.)/i.test(value)) return Globe2;
  if (numericValueForOverview(value)) return Hash;
  return ClipboardList;
};
const trendForValue = (header: string, value: string): "positive" | "negative" | "neutral" | null => {
  const text = value.trim();
  if (!text || (!/^[+-]/.test(text) && !/change|delta|adjust|variance|growth|increase|decrease|trend|difference|diff|movement/i.test(header))) return null;
  const number = parseChartNumber(text);
  if (!Number.isFinite(number)) return null;
  return number > 0 ? "positive" : number < 0 ? "negative" : "neutral";
};
const inputTypeForField = (header: string, value: string): "email" | "date" | "url" | "tel" | "number" | "text" => {
  const key = header.toLowerCase();
  if (/email|e-mail/.test(key) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return "email";
  if (/phone|mobile|telephone|contact/.test(key)) return "tel";
  if (/url|website|web|domain|link/.test(key) || /^(https?:\/\/|www\.)/i.test(value)) return "url";
  if (/date|created|updated|since|deadline|due/.test(key) || /^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/.test(value)) return "date";
  if (/address|city|state|country|location|zip|postal|\bid\b/.test(key)) return "text";
  if (/amount|price|cost|count|quantity|qty|total|score|number|metric/.test(key) || numericValueForOverview(value)) return "number";
  return "text";
};
const dateInputValue = (value: string) => {
  const iso = value.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
};

const createContent = (kind: RowModalTabKind = "details", label = ""): RowModalContentCustomization => ({
  id: `content-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  label,
  kind,
  source_column: "",
  secondary_source_column: "",
  order: 0,
});
const tabContents = (tab: RowModalTabCustomization): RowModalContentCustomization[] => {
  if (Array.isArray(tab.contents)) return [...tab.contents].sort((a, b) => a.order - b.order);
  return [{ id: `${tab.id}-content`, label: tab.label, kind: tab.kind || "details", source_column: tab.source_column || "", order: 0 }];
};
const rowNumber = (row: SheetRow) => {
  const id = String(row._row_id || "");
  const value = Number(id.slice(id.lastIndexOf(":") + 1));
  return Number.isInteger(value) && value >= 2 ? value : 0;
};
const safeUrl = (value: string) => value.trim().startsWith("/") || /^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`;

const mediaKindForUrl = (value: string, header = ""): "image" | "video" | null => {
  const cleanUrl = safeUrl(value).split(/[?#]/)[0];
  // File extensions are more reliable than mixed headings such as
  // "Image and video URLs", especially for CDN URLs with query strings.
  if (/\.(png|jpe?g|gif|webp|avif|svg)$/i.test(cleanUrl)) return "image";
  if (/\.(mp4|webm|ogg|mov|m4v)$/i.test(cleanUrl)) return "video";
  if (/video|clip|movie/i.test(header)) return "video";
  if (/image|photo|thumbnail|picture|media|preview/i.test(header)) return "image";
  return null;
};
const youtubeEmbed = (value: string) => {
  const match = value.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([\w-]{6,})/i);
  return match ? `https://www.youtube.com/embed/${match[1]}` : "";
};
const defaultToolSize = (kind: RowModalTabKind) => {
  if (kind === "field") return { width: 280, height: 145 };
  if (kind === "details") return { width: 580, height: 230 };
  if (kind === "analytics") return { width: 380, height: 230 };
  if (kind === "attachment") return { width: 300, height: 190 };
  if (kind === "comparison") return { width: 360, height: 210 };
  if (kind === "tags") return { width: 280, height: 170 };
  if (["notes", "task"].includes(kind)) return { width: 280, height: 160 };
  if (["text", "number", "url", "status", "metric"].includes(kind)) return { width: 280, height: 145 };
  return { width: 280, height: 180 };
};
const nativeCollectionToolSize = (kind: RowModalTabKind) => {
  if (kind === "task") return { width: 1600, height: 650 };
  if (kind === "tags") return { width: 1200, height: 300 };
  if (kind === "analytics") return { width: 900, height: 420 };
  if (kind === "notes") return { width: 1600, height: 270 };
  return defaultToolSize(kind);
};

export function ConfigurableInfoCard({ id, label, size, defaultSize, position, freeform = false, compactControls = false, canConfigure, dragging, swapTarget = false, onDragStart, onPointerDragStart, onDragEnd, onDrop, onHide, onResize, children, className = "" }: {
  id: string;
  label: string;
  size?: RowModalInfoCardSize;
  defaultSize: RowModalInfoCardSize;
  position?: RowModalInfoCardPosition;
  freeform?: boolean;
  compactControls?: boolean;
  canConfigure: boolean;
  dragging: boolean;
  swapTarget?: boolean;
  onDragStart: (id: string) => void;
  onPointerDragStart?: (event: ReactPointerEvent<HTMLElement>, id: string) => void;
  onDragEnd: () => void;
  onDrop: (id: string) => void;
  onHide: () => void;
  onResize: (size: RowModalInfoCardSize) => void;
  children: RowModalInfoCardContent;
  className?: string;
}) {
  const resolved = size || defaultSize;
  const [liveSize, setLiveSize] = useState<RowModalInfoCardSize>(resolved);
  useEffect(() => { setLiveSize(resolved); }, [resolved.height, resolved.width]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!freeform || !canConfigure || event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, input, select, textarea, a, option, [contenteditable='true'], [data-prevent-card-drag='true'], [data-resize-handle='true']")) return;
    if (target.closest("[role='button']") && !target.closest("[data-card-drag-handle='true']")) return;
    onPointerDragStart?.(event, id);
  };

  const startResize = (event: ReactPointerEvent<HTMLElement>, direction: "corner" | "right" | "bottom" = "corner") => {
    if (!canConfigure || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const card = event.currentTarget.closest<HTMLElement>("[data-info-card]");
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startW = rect.width;
    const startH = rect.height;
    let next = { width: startW, height: startH };

    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = direction === "corner" ? "nwse-resize" : direction === "right" ? "ew-resize" : "ns-resize";

    const move = (pointer: PointerEvent) => {
      const deltaX = pointer.clientX - startX;
      const deltaY = pointer.clientY - startY;
      next = {
        width: direction === "bottom" ? startW : Math.max(64, Math.min(1400, Math.round(startW + deltaX))),
        height: direction === "right" ? startH : Math.max(48, Math.min(1000, Math.round(startH + deltaY))),
      };
      setLiveSize(next);
    };

    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
      onResize({ width: Math.round(next.width), height: Math.round(next.height) });
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
    window.addEventListener("pointercancel", stop, { once: true });
  };

  const inlineActions = typeof children === "function";
  const actions = canConfigure && <div className={`z-30 flex shrink-0 items-center gap-0.5 rounded-md border border-slate-200/90 bg-white/95 p-0.5 dark:border-dark-border dark:bg-dark-bg2/95 ${inlineActions ? "ml-auto max-w-full flex-wrap" : "absolute right-1.5 top-1.5"} ${compactControls ? "opacity-0 transition-opacity group-hover/info:opacity-100 group-focus-within/info:opacity-100 [@media(hover:none)]:opacity-100" : ""}`}>
    <button type="button" draggable={!freeform} onPointerDown={event => { if (freeform && event.button === 0) { event.stopPropagation(); onPointerDragStart?.(event, id); } }} onDragStart={event => { event.stopPropagation(); onDragStart(id); }} onDragEnd={onDragEnd} title={`Drag to move ${label}`} aria-label={`Move ${label}`} className="grid h-5 w-5 touch-none cursor-grab place-items-center rounded text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 active:cursor-grabbing dark:text-dark-text3 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-300"><GripVertical size={12} /></button>
    <button type="button" onClick={onHide} title={`Hide ${label} from Info`} aria-label={`Hide ${label} from Info`} className="grid h-5 w-5 place-items-center rounded text-slate-400 hover:bg-red-50 hover:text-red-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 dark:text-dark-text3 dark:hover:bg-red-500/10 dark:hover:text-red-400"><X size={12} /></button>
  </div>;
  const resizeHandle = canConfigure && (
    <button
      type="button"
      data-resize-handle="true"
      onPointerDown={e => startResize(e, "corner")}
      onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey ? 32 : 16;
        const next = {
          width: Math.max(64, Math.min(1400, liveSize.width + (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0))),
          height: Math.max(48, Math.min(1000, liveSize.height + (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0))),
        };
        setLiveSize(next);
        onResize(next);
      }}
      title={`${Math.round(liveSize.width)} × ${Math.round(liveSize.height)} · Drag to resize, or focus and use arrow keys`}
      aria-label={`Resize ${label}. Use arrow keys to adjust width and height.`}
      className={`z-30 flex touch-none cursor-nwse-resize items-center justify-center rounded text-slate-400 transition-colors hover:text-indigo-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 dark:text-dark-text3 dark:hover:text-indigo-300 group/grip ${inlineActions ? "shrink-0 self-end" : "absolute bottom-1 right-1"} ${compactControls ? "h-4 w-4 opacity-40 hover:opacity-100 group-hover/info:opacity-100 focus-visible:opacity-100" : "h-6 w-6 border border-slate-200 bg-slate-50 hover:border-indigo-300 hover:bg-indigo-50 dark:border-dark-border dark:bg-dark-bg3 dark:hover:border-indigo-500/40"}`}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" className="text-slate-400 transition-colors group-hover/info:text-slate-600 group-hover/grip:text-indigo-600 dark:text-slate-500 dark:group-hover/info:text-slate-300 dark:group-hover/grip:text-indigo-400">
        <path d="M8 2L2 8M8 5L5 8M8 8H8.01" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </button>
  );

  return <div
    data-info-card={id}
    onPointerDown={handlePointerDown}
    onDragOver={event => { if (!freeform && canConfigure) event.preventDefault(); }}
    onDrop={event => { if (!freeform) { event.preventDefault(); onDrop(id); } }}
    style={{
      width: freeform ? `min(calc(100% - 32px), ${liveSize.width}px)` : `min(100%, ${liveSize.width}px)`,
      height: `${liveSize.height}px`,
      left: freeform ? position?.x || 0 : undefined,
      top: freeform ? position?.y || 0 : undefined,
      transition: dragging ? "none" : "left 0.28s cubic-bezier(0.16, 1, 0.3, 1), top 0.28s cubic-bezier(0.16, 1, 0.3, 1), width 0.15s ease-out, height 0.15s ease-out",
    }}
    className={`group/info min-w-0 max-w-full shrink-0 select-none motion-reduce:transition-none focus-within:z-40 ${freeform ? "absolute" : "relative transition-opacity"} ${dragging ? freeform ? "z-50 scale-[1.01] rounded-2xl ring-2 ring-indigo-500 shadow-2xl shadow-indigo-500/30 opacity-100 bg-white dark:bg-dark-bg2 cursor-grabbing" : "opacity-45" : swapTarget ? "z-20 rounded-2xl ring-2 ring-violet-500 ring-offset-2 ring-offset-white dark:ring-offset-dark-bg scale-[0.98] shadow-lg shadow-violet-500/20" : "z-10 opacity-100"} ${className}`}
  >
    {!inlineActions && actions}

    {/* Direct Mouse Drag Resizers: Right edge, Bottom edge, and Bottom-Right Corner */}
    {canConfigure && <>
      <div
        data-resize-handle="true"
        onPointerDown={e => startResize(e, "right")}
        title="Drag right edge to resize width"
        className="absolute right-0 top-3 bottom-3 w-2 z-20 cursor-ew-resize opacity-0 group-hover/info:opacity-100 hover:bg-indigo-500/25 rounded transition-opacity"
      />
      <div
        data-resize-handle="true"
        onPointerDown={e => startResize(e, "bottom")}
        title="Drag bottom edge to resize height"
        className="absolute bottom-0 left-3 right-3 h-2 z-20 cursor-ns-resize opacity-0 group-hover/info:opacity-100 hover:bg-indigo-500/25 rounded transition-opacity"
      />
      {!inlineActions && resizeHandle}
    </>}
    <div className="custom-scrollbar h-full min-h-0 overflow-auto overscroll-contain">{inlineActions ? children(actions, resizeHandle) : children}</div>
  </div>;
}

/**
 * Strict 2D anti-overlap packing solver: guarantees NO card ever overlaps another card.
 * Priority card (being dragged or resized) stays at its intended coordinates,
 * while colliding cards smoothly dodge rightward or slide cleanly down below.
 */
function resolveCollisionFreePositions({
  items,
  sizes,
  positions,
  canvasWidth = 1000,
  activeId,
  padding = 16,
  gap = 14,
}: {
  items: RowModalInfoCardItem[];
  sizes: Record<string, RowModalInfoCardSize>;
  positions: Record<string, RowModalInfoCardPosition>;
  canvasWidth?: number;
  activeId?: string;
  padding?: number;
  gap?: number;
}): Record<string, RowModalInfoCardPosition> {
  const availableWidth = Math.max(320, (canvasWidth || 1000) - padding * 2);
  const result: Record<string, RowModalInfoCardPosition> = {};
  const placed: Array<{ id: string; x: number; y: number; width: number; height: number; right: number; bottom: number }> = [];

  // Place active card first (it has priority)
  if (activeId) {
    const activeItem = items.find(it => it.id === activeId);
    if (activeItem) {
      const size = sizes[activeId] || activeItem.defaultSize || { width: 300, height: 145 };
      const cardWidth = Math.min(Math.max(64, size.width), availableWidth);
      const cardHeight = Math.max(48, size.height);
      const rawPos = positions[activeId] || { x: padding, y: padding };
      const clampedX = Math.max(padding, Math.min(canvasWidth - cardWidth - padding, rawPos.x));
      const clampedY = Math.max(padding, rawPos.y);
      result[activeId] = { x: clampedX, y: clampedY };
      placed.push({
        id: activeId,
        x: clampedX,
        y: clampedY,
        width: cardWidth,
        height: cardHeight,
        right: clampedX + cardWidth,
        bottom: clampedY + cardHeight,
      });
    }
  }

  // Sort remaining cards: top-to-bottom, then left-to-right
  const remaining = items
    .filter(it => it.id !== activeId)
    .sort((a, b) => {
      const posA = positions[a.id] || { x: padding, y: padding };
      const posB = positions[b.id] || { x: padding, y: padding };
      if (Math.abs(posA.y - posB.y) > 12) return posA.y - posB.y;
      return posA.x - posB.x;
    });

  for (const item of remaining) {
    const size = sizes[item.id] || item.defaultSize || { width: 300, height: 145 };
    const cardWidth = Math.min(Math.max(64, size.width), availableWidth);
    const cardHeight = Math.max(48, size.height);
    const reqPos = positions[item.id] || { x: padding, y: padding };

    let currentX = Math.max(padding, Math.min(canvasWidth - cardWidth - padding, reqPos.x));
    let currentY = Math.max(padding, reqPos.y);

    let hasCollision = true;
    let attempts = 0;

    while (hasCollision && attempts < 120) {
      attempts++;
      const currentRight = currentX + cardWidth;
      const currentBottom = currentY + cardHeight;

      // Find any already placed card that overlaps with this candidate box
      const colliding = placed.find(p => {
        const xOverlap = Math.max(0, Math.min(currentRight, p.right) - Math.max(currentX, p.x));
        const yOverlap = Math.max(0, Math.min(currentBottom, p.bottom) - Math.max(currentY, p.y));
        return xOverlap > 0 && yOverlap > 0;
      });

      if (!colliding) {
        hasCollision = false;
        break;
      }

      // If colliding, test shifting to the right of the colliding card on the same horizontal row
      const rightCandidateX = colliding.right + gap;
      if (rightCandidateX + cardWidth <= availableWidth + padding) {
        currentX = rightCandidateX;
      } else {
        // Otherwise, wrap cleanly down below the colliding card
        currentX = padding;
        currentY = colliding.bottom + gap;
      }
    }

    result[item.id] = { x: currentX, y: currentY };
    placed.push({
      id: item.id,
      x: currentX,
      y: currentY,
      width: cardWidth,
      height: cardHeight,
      right: currentX + cardWidth,
      bottom: currentY + cardHeight,
    });
  }

  return result;
}

export type CardLayoutPreset = "side-by-side" | "stacked" | "freeform";

export function computePresetLayout({
  preset,
  items,
  sizes,
  canvasWidth,
  padding = 16,
  gap = 14,
  compact = false,
}: {
  preset: CardLayoutPreset;
  items: RowModalInfoCardItem[];
  sizes: Record<string, RowModalInfoCardSize>;
  canvasWidth: number;
  padding?: number;
  gap?: number;
  compact?: boolean;
}): { positions: Record<string, RowModalInfoCardPosition>; sizes: Record<string, RowModalInfoCardSize> } {
  if (compact && preset !== "freeform") {
    return fitInfoCards(items, canvasWidth || 1000, preset === "stacked", padding, gap);
  }
  const availableWidth = Math.max(320, (canvasWidth || 1000) - padding * 2);
  const nextPositions: Record<string, RowModalInfoCardPosition> = {};
  const nextSizes: Record<string, RowModalInfoCardSize> = { ...sizes };

  if (items.length === 0) return { positions: nextPositions, sizes: nextSizes };

  if (preset === "stacked") {
    let curY = padding;
    for (const item of items) {
      const curSize = sizes[item.id] || item.defaultSize || { width: availableWidth, height: 220 };
      const h = Math.max(80, curSize.height);
      nextSizes[item.id] = { width: availableWidth, height: h };
      nextPositions[item.id] = { x: padding, y: curY };
      curY += h + gap;
    }
    return { positions: nextPositions, sizes: nextSizes };
  }

  if (preset === "side-by-side") {
    const halfWidth = Math.max(260, Math.floor((availableWidth - gap) / 2));

    // Card 0: Item Information
    const item0 = items[0];
    const size0 = sizes[item0.id] || item0.defaultSize || { width: halfWidth, height: 260 };
    const h0 = Math.max(90, size0.height);
    nextSizes[item0.id] = { width: items.length === 1 ? availableWidth : halfWidth, height: h0 };
    nextPositions[item0.id] = { x: padding, y: padding };

    let topRowBottom = padding + h0;

    // Card 1: Risk & CS
    if (items.length > 1) {
      const item1 = items[1];
      const size1 = sizes[item1.id] || item1.defaultSize || { width: halfWidth, height: 260 };
      const h1 = Math.max(90, size1.height);
      nextSizes[item1.id] = { width: halfWidth, height: h1 };
      nextPositions[item1.id] = { x: padding + halfWidth + gap, y: padding };
      topRowBottom = padding + Math.max(h0, h1);
    }

    // Card 2+: Fulfilment below (spans full width), then remaining items paired
    let curY = topRowBottom + gap;
    for (let i = 2; i < items.length; i++) {
      const item = items[i];
      const curSize = sizes[item.id] || item.defaultSize || { width: availableWidth, height: 220 };
      const h = Math.max(80, curSize.height);

      if (i === 2) {
        // Fulfilment below: spans full width
        nextSizes[item.id] = { width: availableWidth, height: h };
        nextPositions[item.id] = { x: padding, y: curY };
        curY += h + gap;
      } else {
        // Any remaining items paired up side-by-side
        const pairIndex = i - 3;
        const isLeft = pairIndex % 2 === 0;
        const isLastSingle = isLeft && i === items.length - 1;

        if (isLastSingle) {
          nextSizes[item.id] = { width: availableWidth, height: h };
          nextPositions[item.id] = { x: padding, y: curY };
          curY += h + gap;
        } else if (isLeft) {
          nextSizes[item.id] = { width: halfWidth, height: h };
          nextPositions[item.id] = { x: padding, y: curY };
        } else {
          nextSizes[item.id] = { width: halfWidth, height: h };
          nextPositions[item.id] = { x: padding + halfWidth + gap, y: curY };
          const prevItem = items[i - 1];
          const prevH = nextSizes[prevItem.id]?.height || h;
          curY += Math.max(prevH, h) + gap;
        }
      }
    }
    return { positions: nextPositions, sizes: nextSizes };
  }

  // Freeform fallback: compact packing
  let curX = padding;
  let curY = padding;
  let rowHeight = 0;
  for (const item of items) {
    const size = sizes[item.id] || item.defaultSize || { width: 300, height: 145 };
    const width = Math.min(Math.max(64, size.width), availableWidth);
    if (curX > padding && curX + width > availableWidth + padding) {
      curX = padding;
      curY += rowHeight + gap;
      rowHeight = 0;
    }
    nextPositions[item.id] = { x: curX, y: curY };
    curX += width + gap;
    rowHeight = Math.max(rowHeight, size.height);
  }
  return { positions: nextPositions, sizes: nextSizes };
}

export function ConfigurableInfoCards({ items, layout, className, freeform = false, canvasMinHeight = 220, compact = false }: {
  items: RowModalInfoCardItem[];
  layout: RowModalInfoLayoutController;
  className?: string;
  freeform?: boolean;
  canvasMinHeight?: number;
  compact?: boolean;
}) {
  const [draggedId, setDraggedId] = useState("");
  const [swapTargetId, setSwapTargetId] = useState("");
  const [canvasWidth, setCanvasWidth] = useState(0);
  const [livePositions, setLivePositions] = useState<Record<string, RowModalInfoCardPosition>>({});
  const presetStorageKey = compact ? "tdo:card-layout-preset:compact" : "tdo:card-layout-preset";
  const [activePreset, setActivePreset] = useState<CardLayoutPreset | "">(() => {
    try {
      const cached = localStorage.getItem(presetStorageKey);
      if (cached === "side-by-side" || cached === "stacked" || cached === "freeform") return cached;
    } catch { /* ignore */ }
    return "";
  });
  const canvasRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const itemById = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  const visibleItems = useMemo(() => {
    const matched = layout.headers.map(id => itemById.get(id)).filter((item): item is RowModalInfoCardItem => Boolean(item));
    if (matched.length > 0) return matched;
    return items;
  }, [layout.headers, itemById, items]);

  const contentPreset = compact && (activePreset === "side-by-side" || activePreset === "stacked");
  // Reflow saved automatic layouts too; a manual resize switches to freeform.
  const automaticLayout = useMemo(() => contentPreset
    ? fitInfoCards(visibleItems, canvasWidth || 1000, activePreset === "stacked")
    : null, [contentPreset, visibleItems, canvasWidth, activePreset]);
  const cardSizes = automaticLayout?.sizes || layout.sizes;

  useEffect(() => {
    if (!freeform) return;
    if (layout.positions && Object.keys(layout.positions).length > 0) {
      setLivePositions(prev => ({ ...prev, ...layout.positions }));
    }
  }, [freeform, layout.positions]);

  useEffect(() => {
    if (!freeform || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const updateWidth = () => setCanvasWidth(canvas.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [freeform]);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const defaultPositions = useMemo(() => {
    if (automaticLayout) return automaticLayout.positions;
    if (compact && (!activePreset || activePreset === "freeform")) {
      return packInfoCards(visibleItems, cardSizes, canvasWidth || 1000);
    }
    if (activePreset) {
      const { positions } = computePresetLayout({
        preset: activePreset,
        compact,
        items: visibleItems,
        sizes: cardSizes,
        canvasWidth: canvasWidth || 1000,
      });
      return positions;
    }
    // Original default positions: natural packed rows with original sizes
    const padding = 16;
    const gap = 14;
    const availableWidth = Math.max(320, (canvasWidth || 1000) - padding * 2);
    let x = padding;
    let y = padding;
    let rowHeight = 0;
    const positions: Record<string, RowModalInfoCardPosition> = {};
    for (const item of visibleItems) {
      const size = cardSizes[item.id] || item.defaultSize || { width: 300, height: 145 };
      const width = Math.min(Math.max(64, size.width), availableWidth);
      if (x > padding && x + width > availableWidth + padding) {
        x = padding;
        y += rowHeight + gap;
        rowHeight = 0;
      }
      positions[item.id] = { x, y };
      x += width + gap;
      rowHeight = Math.max(rowHeight, size.height);
    }
    return positions;
  }, [activePreset, automaticLayout, canvasWidth, compact, cardSizes, visibleItems]);

  // Guaranteed anti-overlap: all positions are sanitized through resolveCollisionFreePositions
  const resolvedPositions = useMemo(() => {
    if (!freeform) return {};
    const inputPositions: Record<string, RowModalInfoCardPosition> = {};
    for (const item of visibleItems) {
      inputPositions[item.id] = (contentPreset ? defaultPositions[item.id] : livePositions[item.id] || layout.positions?.[item.id] || defaultPositions[item.id]) || { x: 16, y: 16 };
    }
    return resolveCollisionFreePositions({
      items: visibleItems,
      sizes: cardSizes,
      positions: inputPositions,
      canvasWidth: canvasWidth || 1000,
      padding: 16,
      gap: 14,
    });
  }, [canvasWidth, contentPreset, defaultPositions, freeform, layout.positions, cardSizes, livePositions, visibleItems]);

  const canvasHeight = Math.max(canvasMinHeight, ...visibleItems.map(item => {
    const size = cardSizes[item.id] || item.defaultSize || { width: 300, height: 145 };
    return (resolvedPositions[item.id]?.y || 16) + size.height + 40;
  }));

  const applyPreset = async (preset: CardLayoutPreset) => {
    setActivePreset(preset);
    try {
      localStorage.setItem(presetStorageKey, preset);
    } catch { /* ignore */ }

    if (preset === "freeform") return;

    const currentCanvasWidth = canvasRef.current?.clientWidth || canvasWidth || 1000;
    const { positions: computedPositions, sizes: computedSizes } = computePresetLayout({
      preset,
      compact,
      items: visibleItems,
      sizes: cardSizes,
      canvasWidth: currentCanvasWidth,
    });

    const nonOverlapping = resolveCollisionFreePositions({
      items: visibleItems,
      sizes: computedSizes,
      positions: computedPositions,
      canvasWidth: currentCanvasWidth,
      padding: 16,
      gap: 14,
    });

    const canvas = canvasRef.current;
    if (canvas) {
      for (const item of visibleItems) {
        const cardEl = canvas.querySelector<HTMLElement>(`[data-info-card="${CSS.escape(item.id)}"]`);
        if (cardEl) {
          cardEl.style.transition = "left 0.28s cubic-bezier(0.16, 1, 0.3, 1), top 0.28s cubic-bezier(0.16, 1, 0.3, 1), width 0.28s cubic-bezier(0.16, 1, 0.3, 1)";
          const pos = nonOverlapping[item.id];
          if (pos) {
            cardEl.style.left = `${pos.x}px`;
            cardEl.style.top = `${pos.y}px`;
          }
        }
      }
    }

    setLivePositions(nonOverlapping);
    if (layout.setSizes) await layout.setSizes(computedSizes);
    if (layout.setPositions) await layout.setPositions(nonOverlapping);
  };

  // Handle card resize via mouse drag from corner or edge: automatically pushes colliding cards away!
  const handleCardResize = (id: string, newSize: RowModalInfoCardSize) => {
    setActivePreset("freeform");
    try { localStorage.setItem(presetStorageKey, "freeform"); } catch { /* ignore */ }

    const nextSizes = { ...cardSizes, [id]: newSize };
    const sizesSaved = layout.setSizes?.(nextSizes);

    if (freeform && layout.setPositions) {
      const nonOverlapping = resolveCollisionFreePositions({
        items: visibleItems,
        sizes: nextSizes,
        positions: resolvedPositions,
        canvasWidth: canvasWidth || 1000,
        activeId: id,
        padding: 16,
        gap: 14,
      });
      setLivePositions(nonOverlapping);
      void Promise.resolve(sizesSaved).then(() => layout.setPositions?.(nonOverlapping));
    }
  };

  const startPointerDrag = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    if (!layout.canConfigure || !layout.setPositions || event.button !== 0) return;
    const canvas = canvasRef.current;
    const card = event.currentTarget.closest<HTMLElement>("[data-info-card]") || (event.currentTarget.matches?.("[data-info-card]") ? event.currentTarget : null);
    if (!canvas || !card) return;
    event.preventDefault(); event.stopPropagation();
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    const start = resolvedPositions[id] || { x: 16, y: 16 };
    const startX = event.clientX; const startY = event.clientY;
    const cardRect = card.getBoundingClientRect();
    let scrollParent: HTMLElement | null = canvas.parentElement;
    while (scrollParent) {
      const overflowY = window.getComputedStyle(scrollParent).overflowY;
      if (overflowY === "auto" || overflowY === "scroll") break;
      scrollParent = scrollParent.parentElement;
    }
    const startScrollTop = scrollParent?.scrollTop || 0;
    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    let latest = start;
    let rafId = 0;

    card.style.willChange = "left, top";
    card.style.zIndex = "100";
    card.style.transition = "none";

    setDraggedId(id);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";

    const movePointer = (pointer: PointerEvent) => {
      const maxX = Math.max(16, canvas.clientWidth - cardRect.width - 16);
      if (scrollParent) {
        const scrollBounds = scrollParent.getBoundingClientRect();
        if (pointer.clientY > scrollBounds.bottom - 64) scrollParent.scrollTop += 24;
        else if (pointer.clientY < scrollBounds.top + 64) scrollParent.scrollTop -= 24;
      }
      const scrollDelta = (scrollParent?.scrollTop || 0) - startScrollTop;
      latest = {
        x: Math.round(Math.max(16, Math.min(maxX, start.x + pointer.clientX - startX))),
        y: Math.round(Math.max(16, Math.min(8000, start.y + pointer.clientY - startY + scrollDelta))),
      };
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          card.style.left = `${latest.x}px`;
          card.style.top = `${latest.y}px`;
          rafId = 0;
        });
      }

      // Live collision preview: check if card is dragged over another card
      const thisSize = cardSizes[id] || itemById.get(id)?.defaultSize || { width: 300, height: 145 };
      const curRect = { left: latest.x, top: latest.y, right: latest.x + thisSize.width, bottom: latest.y + thisSize.height };
      let hoveredCardId = "";
      for (const other of visibleItems) {
        if (other.id === id) continue;
        const otherPos = resolvedPositions[other.id] || { x: 16, y: 16 };
        const otherSize = cardSizes[other.id] || other.defaultSize || { width: 300, height: 145 };
        const xOverlap = Math.max(0, Math.min(curRect.right, otherPos.x + otherSize.width) - Math.max(curRect.left, otherPos.x));
        const yOverlap = Math.max(0, Math.min(curRect.bottom, otherPos.y + otherSize.height) - Math.max(curRect.top, otherPos.y));
        if (xOverlap > 24 && yOverlap > 24) {
          hoveredCardId = other.id;
          break;
        }
      }
      setSwapTargetId(hoveredCardId);
    };

    const cleanup = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      card.style.willChange = "";
      card.style.zIndex = "";
      window.removeEventListener("pointermove", movePointer);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", pointerCancel);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
    };

    const finish = (commit: boolean) => {
      cleanup();
      dragCleanupRef.current = null;
      setDraggedId("");
      setSwapTargetId("");
      if (commit) {
        // Retain the fitted dimensions when a manual drag exits the automatic preset.
        const sizesSaved = contentPreset ? layout.setSizes?.(cardSizes) : undefined;
        setActivePreset("freeform");
        try { localStorage.setItem(presetStorageKey, "freeform"); } catch { /* ignore */ }

        const snappedX = Math.max(16, Math.round(latest.x / 16) * 16);
        const snappedY = Math.max(16, Math.round(latest.y / 16) * 16);
        const targetPositions = { ...resolvedPositions, [id]: { x: snappedX, y: snappedY } };

        // Run anti-overlap solver with dragged card at its final coordinates
        const nonOverlapping = resolveCollisionFreePositions({
          items: visibleItems,
          sizes: cardSizes,
          positions: targetPositions,
          canvasWidth: canvas.clientWidth || canvasWidth || 1000,
          activeId: id,
          padding: 16,
          gap: 14,
        });

        // Apply smooth transition to all moved cards
        for (const other of visibleItems) {
          const otherCard = canvas.querySelector<HTMLElement>(`[data-info-card="${CSS.escape(other.id)}"]`);
          if (otherCard) {
            otherCard.style.transition = "left 0.28s cubic-bezier(0.16, 1, 0.3, 1), top 0.28s cubic-bezier(0.16, 1, 0.3, 1)";
            otherCard.style.left = `${nonOverlapping[other.id].x}px`;
            otherCard.style.top = `${nonOverlapping[other.id].y}px`;
          }
        }

        setLivePositions(nonOverlapping);
        void Promise.resolve(sizesSaved).then(() => layout.setPositions?.(nonOverlapping));
      } else {
        card.style.left = `${start.x}px`;
        card.style.top = `${start.y}px`;
        setLivePositions(layout.positions || {});
      }
    };

    const pointerUp = () => finish(true);
    const pointerCancel = () => finish(false);
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", movePointer);
    window.addEventListener("pointerup", pointerUp, { once: true });
    window.addEventListener("pointercancel", pointerCancel, { once: true });
  };

  const move = (targetId: string) => {
    if (!draggedId || draggedId === targetId || !layout.setHeaders) return;
    const next = [...layout.headers];
    const from = next.indexOf(draggedId);
    const to = next.indexOf(targetId);
    if (from < 0 || to < 0) return;
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setDraggedId("");
    void layout.setHeaders(next);
  };

  const handleResetPositions = async () => {
    setActivePreset("");
    try {
      localStorage.removeItem(presetStorageKey);
    } catch { /* ignore */ }

    // Restore original default card sizes
    const originalSizes: Record<string, RowModalInfoCardSize> = {};
    for (const item of visibleItems) {
      if (item.defaultSize) {
        originalSizes[item.id] = item.defaultSize;
      }
    }
    if (compact) {
      const positions = packInfoCards(visibleItems, originalSizes, canvasRef.current?.clientWidth || canvasWidth || 1000);
      setLivePositions(positions);
      // These callbacks each save the workspace; serialize them to preserve both changes.
      if (layout.setSizes) await layout.setSizes(originalSizes);
      if (layout.setPositions) await layout.setPositions(positions);
      return;
    }
    if (layout.setSizes) void layout.setSizes(originalSizes);

    // Compute original layout positions
    const padding = 16;
    const gap = 14;
    const availableWidth = Math.max(320, (canvasRef.current?.clientWidth || canvasWidth || 1000) - padding * 2);
    let x = padding;
    let y = padding;
    let rowHeight = 0;
    const resetPositions: Record<string, RowModalInfoCardPosition> = {};

    for (const item of visibleItems) {
      const size = originalSizes[item.id] || item.defaultSize || { width: 300, height: 145 };
      const width = Math.min(Math.max(64, size.width), availableWidth);
      if (x > padding && x + width > availableWidth + padding) {
        x = padding;
        y += rowHeight + gap;
        rowHeight = 0;
      }
      resetPositions[item.id] = { x, y };
      x += width + gap;
      rowHeight = Math.max(rowHeight, size.height);
    }

    const nonOverlapping = resolveCollisionFreePositions({
      items: visibleItems,
      sizes: originalSizes,
      positions: resetPositions,
      canvasWidth: canvasRef.current?.clientWidth || canvasWidth || 1000,
      padding: 16,
      gap: 14,
    });

    const canvas = canvasRef.current;
    if (canvas) {
      for (const item of visibleItems) {
        const cardEl = canvas.querySelector<HTMLElement>(`[data-info-card="${CSS.escape(item.id)}"]`);
        if (cardEl) {
          cardEl.style.transition = "left 0.28s cubic-bezier(0.16, 1, 0.3, 1), top 0.28s cubic-bezier(0.16, 1, 0.3, 1), width 0.28s cubic-bezier(0.16, 1, 0.3, 1)";
          const pos = nonOverlapping[item.id];
          if (pos) {
            cardEl.style.left = `${pos.x}px`;
            cardEl.style.top = `${pos.y}px`;
          }
        }
      }
    }

    setLivePositions(nonOverlapping);
    if (layout.setPositions) void layout.setPositions(nonOverlapping);
  };

  const cards = visibleItems.map(item => <ConfigurableInfoCard
    key={item.id}
    id={item.id}
    label={item.label}
    size={cardSizes[item.id]}
    defaultSize={item.defaultSize || { width: 300, height: 145 }}
    position={freeform ? resolvedPositions[item.id] : undefined}
    freeform={freeform}
    compactControls={compact}
    canConfigure={layout.canConfigure && Boolean(freeform ? layout.setPositions : layout.setHeaders)}
    dragging={draggedId === item.id}
    swapTarget={swapTargetId === item.id}
    onDragStart={setDraggedId}
    onPointerDragStart={startPointerDrag}
    onDragEnd={() => setDraggedId("")}
    onDrop={move}
    onHide={() => { if (layout.setHeaders) void layout.setHeaders(layout.headers.filter(id => id !== item.id)); }}
    onResize={size => handleCardResize(item.id, size)}
    className={item.className}
  >{item.content}</ConfigurableInfoCard>);
  if (!freeform) return <div className={className || "flex flex-wrap items-start gap-3"}>{cards}</div>;
  return <div className="space-y-2.5">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-dark-border dark:bg-dark-bg2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-dark-text3">
        <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-dark-text">
          <LayoutGrid size={14} className="shrink-0 text-indigo-500" />
          <span>{visibleItems.length} {visibleItems.length === 1 ? "card" : "cards"}</span>
        </span>
        <span className="hidden md:inline text-[11px] text-slate-500 dark:text-dark-text3">
          {layout.canConfigure ? "Drag a card header to move. Pull a corner to resize." : "Record details"}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <div role="group" aria-label="Card layout" className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-1 text-[11px] font-semibold dark:border-dark-border dark:bg-dark-bg">
          <button
            type="button"
            onClick={() => applyPreset("side-by-side")}
            aria-pressed={activePreset === "side-by-side"}
            title={compact ? "Fit as many content-sized cards per row as the window allows" : "Arrange cards side by side"}
            className={`inline-flex min-h-7 items-center gap-1.5 rounded-md px-2.5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 ${
              activePreset === "side-by-side"
                ? "bg-white font-bold text-indigo-700 shadow-2xs dark:bg-indigo-600 dark:text-white"
                : "text-slate-600 hover:text-slate-900 dark:text-dark-text2 dark:hover:text-white"
            }`}
          >
            <Columns2 size={11} className="shrink-0" />
            <span>Side by Side</span>
          </button>
          <button
            type="button"
            onClick={() => applyPreset("stacked")}
            aria-pressed={activePreset === "stacked"}
            title="Stacked: All cards arranged vertically in a single full-width column"
            className={`inline-flex min-h-7 items-center gap-1.5 rounded-md px-2.5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 ${
              activePreset === "stacked"
                ? "bg-white font-bold text-indigo-700 shadow-2xs dark:bg-indigo-600 dark:text-white"
                : "text-slate-600 hover:text-slate-900 dark:text-dark-text2 dark:hover:text-white"
            }`}
          >
            <Rows3 size={11} className="shrink-0" />
            <span>Stacked</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleResetPositions}
          title="Restore default card sizes and positions"
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[11px] font-semibold text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50/60 hover:text-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text2 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-300"
        >
          <RotateCcw size={12} className="text-slate-400 dark:text-dark-text3" />
          <span>{compact ? "Fit cards" : "Reset"}</span>
        </button>
      </div>
    </div>
    <div
      ref={canvasRef}
      data-info-canvas
      className={`relative overflow-hidden rounded-xl border border-slate-200 bg-slate-50 transition-colors dark:border-dark-border dark:bg-dark-bg/40 ${draggedId ? "ring-2 ring-indigo-500/35" : ""} ${className || ""}`}
      style={{ height: canvasHeight }}
    >
      <div className="sr-only" aria-live="polite">{draggedId ? `${itemById.get(draggedId)?.label || "Card"} is being moved.` : ""}</div>
      {cards}
    </div>
  </div>;
}

function FieldShell({ title, kind, children }: { title: string; kind: RowModalTabKind; children: ReactNode }) {
  const Icon = choiceFor(kind).icon;
  return <section data-content-kind={kind} className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-colors hover:border-slate-300 dark:border-indigo-500/25 dark:bg-gradient-to-br dark:from-indigo-500/[0.07] dark:via-indigo-500/[0.02] dark:to-transparent dark:shadow-lg dark:shadow-indigo-500/[0.04] dark:hover:border-indigo-500/40">
    <div className="mb-3 flex shrink-0 items-center border-b border-slate-200 pb-3 pr-16 dark:border-indigo-500/15"><span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-100/70 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wide text-indigo-700 dark:border-indigo-500/25 dark:bg-indigo-500/15 dark:text-indigo-300"><Icon size={12} className="shrink-0" /><span className="truncate">{title || choiceFor(kind).label}</span></span></div>
    <div data-tool-body className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</div>
  </section>;
}

function TruncatedInfoValue({ value }: { value: string }) {
  if (!value) return <span className="ml-1 min-w-0 truncate italic text-slate-400">No value</span>;
  const showTooltip = value.trim().length >= "Online Store, Point of Sale, Facebook & Instagram".length;
  if (!showTooltip) return <span className="ml-1 min-w-0 flex-1 truncate text-slate-600 dark:text-dark-text2">{value}</span>;
  return <span className="group relative ml-1 min-w-0 flex-1">
    <span tabIndex={0} className="block cursor-default truncate rounded-sm text-slate-600 outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 dark:text-dark-text2">{value}</span>
    <span role="tooltip" className="pointer-events-none absolute left-0 top-full z-[80] mt-1.5 hidden w-max max-w-[min(24rem,70vw)] whitespace-normal break-words rounded-lg border border-slate-200 bg-slate-950 px-3 py-2 text-[11px] font-medium leading-5 text-white shadow-xl shadow-slate-950/25 group-hover:block group-focus-within:block dark:border-indigo-400/25 dark:bg-slate-900">
      {value}
    </span>
  </span>;
}

function RowOverview({ contextLabel, title, headers, row }: { contextLabel: string; title: string; headers: string[]; row: SheetRow }) {
  const filledHeaders = headers.filter(header => String(row[header] || "").trim());
  const statusHeader = headers.find(header => /status|state|priority/i.test(header) && String(row[header] || "").trim());
  const statusValue = statusHeader ? String(row[statusHeader] || "").trim() : "Live data";
  const secondary = headers.map(header => String(row[header] || "").trim()).filter(value => value && !title.includes(value)).slice(0, 2).join(" · ");
  const highlighted = headers.filter(header => /store|country|status|priority|channel|category|type/i.test(header) && String(row[header] || "").trim()).slice(0, 4);
  return <section className="space-y-4">
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-colors hover:border-slate-300 dark:border-indigo-500/25 dark:bg-gradient-to-br dark:from-indigo-500/[0.07] dark:via-indigo-500/[0.02] dark:to-transparent dark:shadow-lg dark:shadow-indigo-500/[0.04] dark:hover:border-indigo-500/40">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0"><div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">{contextLabel} overview</div><div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-xs font-bold text-slate-950 dark:text-dark-text">{title}</h3><span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[9px] font-bold text-indigo-700 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300"><span className="mr-1 h-1.5 w-1.5 rounded-full bg-indigo-500" />{statusValue}</span></div>{secondary && <div className="mt-1 truncate text-xs text-slate-500 dark:text-dark-text3">{secondary}</div>}</div>
        <div className="flex flex-wrap items-center gap-2"><span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[10px] font-semibold text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2">{headers.length} fields</span><span className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[10px] font-semibold text-indigo-700 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300">{filledHeaders.length} filled</span></div>
      </div>
      {highlighted.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{highlighted.map(header => <span key={header} className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1 text-[10px] font-bold text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"><span className="h-1.5 w-1.5 rounded-full bg-current" />{row[header]}</span>)}</div>}
    </div>
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-colors hover:border-slate-300 dark:border-indigo-500/25 dark:bg-gradient-to-br dark:from-indigo-500/[0.07] dark:via-indigo-500/[0.02] dark:to-transparent dark:shadow-lg dark:shadow-indigo-500/[0.04] dark:hover:border-indigo-500/40">
      <div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-3 dark:border-dark-border/50"><div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-slate-900 dark:text-dark-text"><LayoutGrid size={13} />Record fields</div><span className="text-[10px] text-slate-400 dark:text-dark-text3">{filledHeaders.length} of {headers.length} completed</span></div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">{headers.map(header => { const value = String(row[header] || "").trim(); const isUrl = /^(https?:\/\/|www\.)/i.test(value); const href = value.startsWith("www.") ? `https://${value}` : value; const isImage = isUrl && (/image|photo|thumbnail|picture/i.test(header) || /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i.test(href)); const isNumeric = value !== "" && numericValueForOverview(value); const Icon = isImage ? ImageIcon : isUrl ? Link2 : isNumeric ? Hash : Type; return <article key={header} className={`group min-w-0 rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-indigo-300 dark:border-indigo-500/20 dark:bg-dark-bg2 dark:hover:border-indigo-500/40 ${value.length > 120 ? "sm:col-span-2" : ""}`}><div className="mb-3"><span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[9px] font-bold uppercase tracking-wide text-indigo-700 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300"><Icon size={11} className="shrink-0" /><span className="truncate">{header}</span></span></div>{isImage ? <a href={href} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-slate-200 dark:border-dark-border"><img src={href} alt={header} className="h-32 w-full object-cover" /></a> : isUrl ? <a href={safeUrl(value)} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400"><span className="truncate">{value}</span><ExternalLink size={11} className="shrink-0" /></a> : <div className={`min-h-5 break-words text-xs font-medium leading-5 ${value ? "text-slate-800 dark:text-dark-text2" : "italic text-slate-400 dark:text-dark-text3"}`}>{value || "No value"}</div>}</article>; })}</div>
    </div>
  </section>;
}

function CustomerStyleRowOverview({ contextLabel, headers, row, rows, canEdit, canConfigure, readOnlyHeaders, onSaveField, infoCardSizes, onInfoCardSizesChange, onHeadersChange }: {
  contextLabel: string;
  headers: string[];
  row: SheetRow;
  rows: SheetRow[];
  canEdit: boolean;
  canConfigure: boolean;
  readOnlyHeaders: string[];
  onSaveField: (header: string, value: string) => Promise<void>;
  infoCardSizes: Record<string, RowModalInfoCardSize>;
  onInfoCardSizesChange?: (sizes: Record<string, RowModalInfoCardSize>) => Promise<unknown> | unknown;
  onHeadersChange?: (headers: string[]) => Promise<unknown> | unknown;
}) {
  const filledHeaders = headers.filter(header => String(row[header] || "").trim());
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!error) return; const timer = window.setTimeout(() => setError(""), 5000); return () => window.clearTimeout(timer); }, [error]);
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(headers.map(header => [header, String(row[header] || "")])));
  const [draggedHeader, setDraggedHeader] = useState("");
  const cancel = () => { setDraft(Object.fromEntries(headers.map(header => [header, String(row[header] || "")]))); setError(""); setEditing(false); };
  const save = async () => {
    setSaving(true); setError("");
    try {
      for (const header of headers) {
        if (readOnlyHeaders.includes(header) || draft[header] === String(row[header] || "")) continue;
        await onSaveField(header, draft[header] || "");
      }
      setEditing(false);
    } catch { setError("We couldn't save those changes. Please try again."); }
    finally { setSaving(false); }
  };
  return <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
    <div className="mb-4 flex items-center gap-3">
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-indigo-300 bg-indigo-50 px-3 py-2 text-[10px] font-bold uppercase tracking-wide text-indigo-700 dark:border-indigo-500/35 dark:bg-indigo-500/10 dark:text-indigo-300"><LayoutGrid size={12} />{contextLabel} details</span>
      <span className="h-px flex-1 bg-slate-200 dark:bg-dark-border" />
      <span className="shrink-0 text-[10px] font-semibold text-slate-500 dark:text-dark-text3">{filledHeaders.length} of {headers.length} fields</span>
      {canEdit && !editing && <button type="button" onClick={() => setEditing(true)} className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-[11px] font-bold text-indigo-700 shadow-sm transition-colors hover:border-indigo-300 hover:bg-indigo-100 dark:border-indigo-500/35 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/15"><Pencil size={12} />Edit details</button>}
      {editing && <div className="flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1 shadow-sm dark:border-dark-border dark:bg-dark-bg3/70"><button type="button" disabled={saving} onClick={cancel} className="inline-flex h-8 min-w-[82px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[11px] font-bold text-slate-600 transition-colors hover:bg-white hover:text-slate-900 disabled:opacity-50 dark:text-dark-text2 dark:hover:bg-dark-bg2 dark:hover:text-dark-text"><X size={12} />Cancel</button><button type="button" disabled={saving} onClick={() => void save()} className="inline-flex h-8 min-w-[78px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-3 text-[11px] font-bold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:opacity-50">{saving ? <SkBlock width={12} height={12} /> : <Save size={12} />}{saving ? "Saving" : "Save"}</button></div>}
    </div>
    {error && <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[10px] text-red-600 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-300">{error}</div>}
    <div className="flex flex-wrap items-start gap-3">{headers.map(header => {
      const value = String((editing ? draft[header] : row[header]) || "").trim();
      const isUrl = /^(https?:\/\/|www\.)/i.test(value);
      const href = value.startsWith("www.") ? `https://${value}` : value;
      const isImage = isUrl && (/image|photo|thumbnail|picture/i.test(header) || /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i.test(href));
      const Icon = isImage ? ImageIcon : iconForField(header, value);
      const inputType = inputTypeForField(header, value);
      const options = /status|priority|stage|type|category/i.test(header) ? Array.from(new Set(rows.map(item => String(item[header] || "").trim()).filter(Boolean))).slice(0, 30) : [];
      const readOnly = readOnlyHeaders.includes(header);
      return <ConfigurableInfoCard key={header} id={header} label={header} size={infoCardSizes[header]} defaultSize={value.length > 100 ? { width: 560, height: 180 } : { width: 300, height: 145 }} canConfigure={canConfigure && Boolean(onHeadersChange)} dragging={draggedHeader === header} onDragStart={setDraggedHeader} onDragEnd={() => setDraggedHeader("")} onDrop={target => {
        if (!draggedHeader || draggedHeader === target || !onHeadersChange) return;
        const next = [...headers]; const from = next.indexOf(draggedHeader); const to = next.indexOf(target);
        if (from < 0 || to < 0) return;
        const [moved] = next.splice(from, 1); next.splice(to, 0, moved); setDraggedHeader(""); void onHeadersChange(next);
      }} onHide={() => { if (onHeadersChange) void onHeadersChange(headers.filter(item => item !== header)); }} onResize={size => { if (onInfoCardSizesChange) void onInfoCardSizesChange({ ...infoCardSizes, [header]: size }); }}>
        <article className="h-full min-w-0 overflow-auto rounded-lg border border-slate-200 bg-white p-4 transition-colors hover:border-indigo-300 dark:border-dark-border dark:bg-dark-bg2 dark:hover:border-indigo-500/40">
          <div className="mb-3 flex items-center justify-between gap-2"><span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-100/70 px-2 py-1 text-[9px] font-bold uppercase tracking-wide text-indigo-700 dark:border-indigo-500/25 dark:bg-indigo-500/15 dark:text-indigo-300"><Icon size={11} className="shrink-0" /><span className="truncate">{header}</span></span>{readOnly && editing && <span className="text-[8px] font-bold uppercase text-slate-400">Read only</span>}</div>
          {editing ? (options.length > 0 && !readOnly ? <select value={draft[header] || ""} onChange={event => setDraft(current => ({ ...current, [header]: event.target.value }))} className="input-field h-9 w-full text-xs"><option value="">No value</option>{options.map(option => <option key={option} value={option}>{option}</option>)}</select> : <input disabled={readOnly} type={inputType} value={inputType === "date" ? dateInputValue(draft[header] || "") : draft[header] || ""} onChange={event => setDraft(current => ({ ...current, [header]: event.target.value }))} className="input-field h-9 w-full text-xs disabled:opacity-60" placeholder={inputType === "url" ? "https://example.com" : inputType === "email" ? "name@example.com" : inputType === "tel" ? "+1 555 000 0000" : `Enter ${header}`} />) : isImage ? <a href={href} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-md border border-slate-200 dark:border-dark-border"><img src={href} alt={header} className="h-32 w-full object-cover" /></a> : inputType === "email" && value ? <a href={`mailto:${value}`} className="block truncate text-xs font-semibold text-slate-900 underline decoration-dotted underline-offset-4 dark:text-dark-text">{value}</a> : inputType === "tel" && value ? <a href={`tel:${value}`} className="block truncate text-xs font-semibold text-slate-900 dark:text-dark-text">{value}</a> : isUrl ? <a href={safeUrl(value)} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-900 underline decoration-dotted underline-offset-4 dark:text-dark-text"><span className="truncate">{value}</span><ExternalLink size={11} className="shrink-0" /></a> : <div className={`min-h-5 break-words text-xs font-semibold leading-5 ${value ? "text-slate-900 dark:text-dark-text" : "italic text-slate-400 dark:text-dark-text3"}`}>{value || "No value"}</div>}
        </article></ConfigurableInfoCard>;
    })}</div>
  </section>;
}

function InlineCollectionDetailField({ header, value, rows, canEdit, readOnly, onSave }: { header: string; value: string; rows: SheetRow[]; canEdit: boolean; readOnly: boolean; onSave: (value: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!editing) setDraft(value); }, [editing, value]);
  const wideField = value.length > 150 || /what it means|description|details?/i.test(header);
  const multiline = value.length > 70 || /error|what to check|where to look|what it means|pass criteria|description|details?/i.test(header);
  const options = /status|priority|stage|type|category/i.test(header)
    ? Array.from(new Set(rows.map(item => String(item[header] || "").trim()).filter(Boolean))).slice(0, 30)
    : [];
  const save = async (nextValue = draft) => {
    if (savingRef.current) return;
    if (nextValue === value) { setEditing(false); return; }
    savingRef.current = true;
    setSaving(true); setError("");
    try { await onSave(nextValue); setEditing(false); }
    catch { setError("Could not save this value."); }
    finally { savingRef.current = false; setSaving(false); }
  };
  const cancel = () => { setDraft(value); setError(""); setEditing(false); };
  return <div className={`group/field relative min-w-0 border-b border-slate-100 px-2.5 py-2.5 transition-colors last:border-b-0 dark:border-dark-border/70 ${wideField ? "md:col-span-2 xl:col-span-3" : ""} ${canEdit && !readOnly ? "hover:bg-indigo-50/50 dark:hover:bg-indigo-500/[0.05]" : ""}`}>
    <div className="mb-1 flex items-center justify-between gap-2"><span className="text-[10px] font-bold text-slate-700 dark:text-dark-text">{header}</span>{saving ? <SkBlock width={10} height={10} /> : null}</div>
    {editing ? <div onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); cancel(); } else if (event.key === "Enter" && !(event.shiftKey && multiline)) { event.preventDefault(); void save(); } }}>
      {options.length ? <ModalPicker autoOpen openDownwards maxMenuHeight={220} value={draft} placeholder="No value" options={[{ value: "", label: "No value" }, ...options.map(option => ({ value: option, label: option }))]} onChange={nextValue => { setDraft(nextValue); void save(nextValue); }} /> : multiline ? <textarea autoFocus disabled={saving} rows={Math.min(5, Math.max(2, Math.ceil(draft.length / 130)))} value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => void save()} className="input-field min-h-16 w-full resize-y p-2 text-xs leading-5" /> : <input autoFocus disabled={saving} type={inputTypeForField(header, draft)} value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => void save()} className="input-field h-8 w-full text-xs" />}
      {error && <div className="mt-1 text-[10px] font-semibold text-red-500">{error}</div>}
    </div> : <div role={canEdit && !readOnly ? "button" : undefined} tabIndex={canEdit && !readOnly ? 0 : undefined} onClick={() => { if (canEdit && !readOnly) setEditing(true); }} onKeyDown={event => { if (canEdit && !readOnly && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); setEditing(true); } }} className={`block w-full min-w-0 text-left text-xs leading-5 ${value ? "text-slate-800 dark:text-dark-text2" : "italic text-slate-400 dark:text-dark-text3"} ${canEdit && !readOnly ? "cursor-text outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60" : ""}`}><span className="block max-w-5xl whitespace-pre-wrap break-words">{value || "No value"}</span></div>}
  </div>;
}

function CollectionStyleRowOverview({ contextLabel, headers, kpiHeaders, row, rows, canEdit, canConfigure, readOnlyHeaders, onSaveField, directFieldEditing = false, infoCardSizes, onInfoCardSizesChange, onHeadersChange }: {
  contextLabel: string;
  headers: string[];
  kpiHeaders: string[];
  row: SheetRow;
  rows: SheetRow[];
  canEdit: boolean;
  canConfigure: boolean;
  readOnlyHeaders: string[];
  onSaveField: (header: string, value: string) => Promise<void>;
  directFieldEditing?: boolean;
  infoCardSizes: Record<string, RowModalInfoCardSize>;
  onInfoCardSizesChange?: (sizes: Record<string, RowModalInfoCardSize>) => Promise<unknown> | unknown;
  onHeadersChange?: (headers: string[]) => Promise<unknown> | unknown;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!error) return; const timer = window.setTimeout(() => setError(""), 5000); return () => window.clearTimeout(timer); }, [error]);
  const [mediaIndex, setMediaIndex] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [draggedHeader, setDraggedHeader] = useState("");
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(headers.map(header => [header, String(row[header] || "")])));
  useEffect(() => { setDraft(Object.fromEntries(headers.map(header => [header, String(row[header] || "")]))); }, [headers, row]);
  const mediaItems = useMemo(() => {
    return Object.entries(row).flatMap(([header, rawValue]) => {
      const text = String(rawValue || "").trim();
      const values = text.startsWith("/") ? [text] : text.match(/(?:https?:\/\/|www\.)[^\s,;|\"'<>\]\)]+/gi) || [];
      return values.flatMap(value => {
        const url = safeUrl(value);
        const kind = mediaKindForUrl(url, header);
        if (!kind) return [];
        return [{ url, kind, header }];
      });
    });
  }, [row]);
  useEffect(() => { setMediaIndex(current => Math.min(current, Math.max(0, mediaItems.length - 1))); }, [mediaItems.length]);
  const mediaHeaders = useMemo(() => new Set(mediaItems.map(item => item.header)), [mediaItems]);
  const detailHeaders = headers.filter(header => !mediaHeaders.has(header));
  const activeMedia = mediaItems[mediaIndex];
  const openPreview = () => { setPreviewZoom(1); setPreviewOpen(true); };
  const save = async () => {
    setSaving(true); setError("");
    try {
      for (const header of headers) {
        if (readOnlyHeaders.includes(header) || draft[header] === String(row[header] || "")) continue;
        await onSaveField(header, draft[header] || "");
      }
      setEditing(false);
    } catch { setError("We couldn't save those changes. Please try again."); }
    finally { setSaving(false); }
  };
  const cancel = () => { setDraft(Object.fromEntries(headers.map(header => [header, String(row[header] || "")]))); setError(""); setEditing(false); };
  return <section className="space-y-5">
    {kpiHeaders.length > 0 && <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">{kpiHeaders.map(header => { const value = String(row[header] || ""); const parsed = parseChartNumber(value); const tone = Number.isFinite(parsed) && parsed < 0 ? "border-red-400 bg-red-50 dark:bg-red-500/10" : Number.isFinite(parsed) && parsed > 0 ? "border-emerald-400 bg-emerald-50 dark:bg-emerald-500/10" : "border-slate-300 bg-slate-50 dark:border-dark-border dark:bg-dark-bg3"; return <article key={header} className={`min-w-0 rounded-xl border px-4 py-3 ${tone}`}><div className="truncate text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">{header}</div><div className={`mt-2 truncate text-xl font-bold tabular-nums ${Number.isFinite(parsed) && parsed < 0 ? "text-red-600 dark:text-red-300" : Number.isFinite(parsed) && parsed > 0 ? "text-emerald-700 dark:text-emerald-300" : "text-slate-950 dark:text-dark-text"}`}>{value || "—"}</div></article>; })}</div>}
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-dark-border dark:bg-dark-bg2/70">
      <div className="mb-2 flex flex-wrap items-center gap-2"><span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-300 bg-indigo-50 text-indigo-600 dark:border-indigo-500/40 dark:bg-indigo-500/10 dark:text-indigo-300"><Database size={13} /></span><h3 className="text-[11px] font-bold uppercase tracking-wide text-indigo-900 dark:text-indigo-200">{contextLabel} details</h3><span className="h-px min-w-8 flex-1 bg-slate-200 dark:bg-dark-border" />{directFieldEditing && canEdit && <span className="text-[9px] font-semibold text-slate-400 dark:text-dark-text3">Click any value to edit</span>}{canEdit && !editing && !directFieldEditing && <button type="button" onClick={() => setEditing(true)} className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-200 bg-white px-3 text-[10px] font-bold text-indigo-700 shadow-sm transition-colors hover:border-indigo-300 hover:bg-indigo-50 dark:border-indigo-500/35 dark:bg-dark-bg3 dark:text-indigo-300 dark:hover:bg-indigo-500/10"><Pencil size={11} />Edit details</button>}{editing && !directFieldEditing && <div className="flex shrink-0 items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-sm dark:border-dark-border dark:bg-dark-bg3"><button type="button" disabled={saving} onClick={cancel} className="inline-flex h-7 min-w-[76px] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2.5 text-[10px] font-bold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:text-dark-text2 dark:hover:bg-dark-bg2 dark:hover:text-dark-text"><X size={11} />Cancel</button><button type="button" disabled={saving} onClick={() => void save()} className="inline-flex h-7 min-w-[72px] items-center justify-center gap-1 whitespace-nowrap rounded-lg bg-indigo-600 px-2.5 text-[10px] font-bold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:opacity-50">{saving ? <SkBlock width={11} height={11} /> : <Save size={11} />}{saving ? "Saving" : "Save"}</button></div>}</div>
      {error && <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-300">{error}</div>}
      <div className={`flex items-stretch gap-3 ${mediaItems.length ? "flex-col lg:flex-row" : ""}`}>
        {activeMedia && <div className="relative flex h-48 w-fit max-w-full shrink-0 self-start overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-dark-border dark:bg-dark-bg3 sm:h-52">
          {activeMedia.kind === "video" ? <video key={activeMedia.url} src={activeMedia.url} controls preload="metadata" className="h-full w-auto max-w-[min(55vw,380px)] object-contain" /> : <button type="button" onClick={openPreview} className="h-full w-auto max-w-full cursor-zoom-in" title="Open image preview"><img src={activeMedia.url} alt={activeMedia.header} className="h-full w-auto max-w-[min(55vw,380px)] object-contain" /></button>}
          {mediaItems.length > 1 && <div className="absolute left-2 top-2 rounded-full border border-white/60 bg-slate-950/70 px-2 py-0.5 text-[9px] font-bold text-white shadow-sm backdrop-blur">{mediaIndex + 1}/{mediaItems.length}</div>}
          {mediaItems.length > 1 && <><button type="button" aria-label="Previous media" onClick={() => setMediaIndex(current => (current - 1 + mediaItems.length) % mediaItems.length)} className="absolute left-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full border border-white/70 bg-white/90 text-slate-800 shadow-md transition-transform hover:scale-105"><ChevronLeft size={14} /></button><button type="button" aria-label="Next media" onClick={() => setMediaIndex(current => (current + 1) % mediaItems.length)} className="absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full border border-white/70 bg-white/90 text-slate-800 shadow-md transition-transform hover:scale-105"><ChevronRight size={14} /></button></>}
        </div>}
        <div className="h-full min-w-0 flex-1 rounded-xl border border-slate-200 bg-white p-2 dark:border-dark-border dark:bg-dark-bg2"><div className="flex flex-wrap items-start gap-2">{detailHeaders.map(header => {
          const value = String((editing ? draft[header] : row[header]) || "").trim();
          const inputType = inputTypeForField(header, value);
          const readOnly = readOnlyHeaders.includes(header);
          const options = /status|priority|stage|type|category/i.test(header) ? Array.from(new Set(rows.map(item => String(item[header] || "").trim()).filter(Boolean))).slice(0, 30) : [];
          const isUrl = /^(https?:\/\/|www\.)/i.test(value);
          const trend = trendForValue(header, value);
          const content = directFieldEditing
            ? <InlineCollectionDetailField header={header} value={value} rows={rows} canEdit={canEdit} readOnly={readOnly} onSave={next => onSaveField(header, next)} />
            : <div className="flex h-full min-w-0 items-start rounded-lg px-2.5 py-2 text-xs leading-5"><span className="shrink-0 font-bold text-slate-900 dark:text-dark-text">{header}:</span>{editing ? (options.length && !readOnly ? <select value={draft[header] || ""} onChange={event => setDraft(current => ({ ...current, [header]: event.target.value }))} className="input-field ml-2 inline-flex h-7 min-w-0 flex-1 text-xs"><option value="">No value</option>{options.map(option => <option key={option}>{option}</option>)}</select> : <input disabled={readOnly} type={inputType} value={inputType === "date" ? dateInputValue(draft[header] || "") : draft[header] || ""} onChange={event => setDraft(current => ({ ...current, [header]: event.target.value }))} className="input-field ml-2 inline-flex h-7 min-w-0 flex-1 text-xs disabled:opacity-60" />) : isUrl ? <a href={safeUrl(value)} target="_blank" rel="noreferrer" title={value} className="ml-1 inline-flex h-5 shrink-0 items-center gap-1 rounded border border-sky-400/30 bg-sky-500/10 px-1.5 text-[9px] font-semibold text-sky-700 transition-colors hover:bg-sky-500/15 dark:text-sky-300"><ExternalLink size={9} /><span>{/image|photo|thumbnail|picture/i.test(header) ? "Open image" : /website|domain/i.test(header) ? "Open website" : "Open link"}</span></a> : trend ? <span className={`ml-1 inline-flex shrink-0 items-center rounded-full border px-1.5 py-px text-[10px] font-bold leading-4 tabular-nums ${trend === "positive" ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300" : trend === "negative" ? "border-red-300 bg-red-50 text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300" : "border-slate-300 bg-slate-50 text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3"}`}>{trend === "positive" && !value.startsWith("+") ? "+" : ""}{value || "0"}</span> : <TruncatedInfoValue value={value} />}</div>;
          return <ConfigurableInfoCard key={header} id={header} label={header} size={infoCardSizes[header]} defaultSize={{ width: value.length > 150 ? 560 : 300, height: value.length > 150 ? 150 : 92 }} canConfigure={canConfigure && Boolean(onHeadersChange)} dragging={draggedHeader === header} onDragStart={setDraggedHeader} onDragEnd={() => setDraggedHeader("")} onDrop={target => {
            if (!draggedHeader || draggedHeader === target || !onHeadersChange) return;
            const next = [...headers]; const from = next.indexOf(draggedHeader); const to = next.indexOf(target);
            if (from < 0 || to < 0) return;
            const [moved] = next.splice(from, 1); next.splice(to, 0, moved); setDraggedHeader(""); void onHeadersChange(next);
          }} onHide={() => { if (onHeadersChange) void onHeadersChange(headers.filter(item => item !== header)); }} onResize={size => { if (onInfoCardSizesChange) void onInfoCardSizesChange({ ...infoCardSizes, [header]: size }); }}>{content}</ConfigurableInfoCard>;
        })}</div></div>
      </div>
      {previewOpen && activeMedia?.kind === "image" && createPortal(<div className="fixed inset-0 z-[11000] grid place-items-center bg-slate-950/10 p-6 backdrop-blur-md" onMouseDown={() => setPreviewOpen(false)}><div className="relative inline-flex max-h-[82vh] max-w-[86vw] items-center justify-center overflow-hidden rounded-xl shadow-2xl" onMouseDown={event => event.stopPropagation()}><img src={activeMedia.url} alt={activeMedia.header} draggable={false} onWheel={event => { event.preventDefault(); event.stopPropagation(); setPreviewZoom(value => Math.min(4, Math.max(1, value + (event.deltaY < 0 ? 0.2 : -0.2)))); }} style={{ transform: `scale(${previewZoom})` }} className="block max-h-[82vh] max-w-[86vw] select-none object-contain transition-transform duration-100" />{mediaItems.length > 1 && <><button type="button" aria-label="Previous image" onClick={() => { setMediaIndex(current => (current - 1 + mediaItems.length) % mediaItems.length); setPreviewZoom(1); }} className="absolute left-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full border border-white/25 bg-slate-950/55 text-white shadow-lg hover:bg-slate-950/75"><ChevronLeft size={16} /></button><button type="button" aria-label="Next image" onClick={() => { setMediaIndex(current => (current + 1) % mediaItems.length); setPreviewZoom(1); }} className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full border border-white/25 bg-slate-950/55 text-white shadow-lg hover:bg-slate-950/75"><ChevronRight size={16} /></button></>}</div></div>, document.body)}
    </div>
  </section>;
}

export function RowTagsPanel({ value, canEdit, onChange }: { value: ContentValue; canEdit: boolean; onChange: (value: ContentValue) => void }) {
  // Match the Product page's familiar tag-board groups for Collection records
  // too, so operators do not have to learn two tag layouts.
  const defaults: TagBoardCategory[] = ["Pin Tag", "Best Tag", "Top Tag", "No Tag", "Collection Tag"].map((name, index) => ({ id: `default-${index}`, name, tags: [] }));
  const savedCategories: TagBoardCategory[] = Array.isArray(value.tagCategories) ? value.tagCategories : [];
  const categories: TagBoardCategory[] = savedCategories.length
    ? [...savedCategories, ...defaults.filter(defaultCategory => !savedCategories.some(category => category.name.toLocaleLowerCase() === defaultCategory.name.toLocaleLowerCase()))]
    : defaults;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [duplicateNotice, setDuplicateNotice] = useState("");
  useEffect(() => {
    if (!duplicateNotice) return;
    const timer = window.setTimeout(() => setDuplicateNotice(""), 3000);
    return () => window.clearTimeout(timer);
  }, [duplicateNotice]);
  const commit = (next: TagBoardCategory[]) => onChange({ ...value, tagCategories: next });
  const update = (id: string, changes: Partial<TagBoardCategory>) => commit(categories.map(category => category.id === id ? { ...category, ...changes } : category));
  const addTag = (category: TagBoardCategory) => {
    const label = String(drafts[category.id] || "").trim();
    if (!label) return;
    if (category.tags.some(tag => tag.label.toLocaleLowerCase() === label.toLocaleLowerCase())) {
      setDuplicateNotice("That tag already exists in this group.");
      return;
    }
    update(category.id, { tags: [...category.tags, { id: `tag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, label, selected: false }] });
    setDrafts(current => ({ ...current, [category.id]: "" }));
  };
  const selectedCount = categories.reduce((total, category) => total + category.tags.filter(tag => tag.selected).length, 0);
  const tones = ["emerald", "sky", "amber", "violet", "rose"];
  return <section className="relative flex h-full min-h-0 flex-col rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2">
    <TagSheetNote />
    {duplicateNotice && <div role="status" className="pointer-events-none absolute right-4 top-3 z-20 rounded-lg border border-amber-300 bg-white px-3 py-2 text-[10px] font-semibold text-amber-700 shadow-lg dark:border-amber-500/40 dark:bg-dark-bg2 dark:text-amber-300">{duplicateNotice}</div>}
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3"><div><div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-300"><Tags size={14} />Tags</div><div className="mt-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300"><Check size={11} className="mr-1 inline" />{selectedCount} applied</div></div></div>
    <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2 custom-scrollbar">{categories.map((category, index) => { const tone = tones[index % tones.length]; const accent = tone === "emerald" ? "bg-emerald-500" : tone === "sky" ? "bg-sky-500" : tone === "amber" ? "bg-amber-500" : tone === "violet" ? "bg-violet-500" : "bg-rose-500"; const selectedClass = tone === "emerald" ? "border-emerald-400/40 bg-emerald-500/10" : tone === "sky" ? "border-sky-400/40 bg-sky-500/10" : tone === "amber" ? "border-amber-400/40 bg-amber-500/10" : tone === "violet" ? "border-violet-400/40 bg-violet-500/10" : "border-rose-400/40 bg-rose-500/10"; return <article key={category.id} className="flex min-h-0 w-60 min-w-60 flex-col border-r border-dark-border pr-3 last:border-r-0"><div className="mb-2 flex h-11 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg3/40 px-2"><span className={`h-5 w-1 rounded-full ${accent}`} />{canEdit ? <input value={category.name} onChange={event => update(category.id, { name: event.target.value })} className="min-w-0 flex-1 bg-transparent text-xs font-bold outline-none" /> : <h4 className="min-w-0 flex-1 truncate text-xs font-bold">{category.name}</h4>}<span className="text-[10px] text-dark-text3">{category.tags.length}</span>{canEdit && categories.length > 1 && <button type="button" onClick={() => commit(categories.filter(item => item.id !== category.id))} className="grid h-7 w-7 place-items-center rounded-md border border-dark-border text-dark-text3 hover:border-red-400/40 hover:text-red-400"><Trash2 size={12} /></button>}</div>{canEdit && <div className="mb-2 flex gap-1.5"><input value={drafts[category.id] || ""} onChange={event => setDrafts(current => ({ ...current, [category.id]: event.target.value }))} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addTag(category); } }} className="input-field h-8 min-w-0 flex-1 text-xs" placeholder="New tag" /><button type="button" onClick={() => addTag(category)} className="grid h-8 w-9 shrink-0 place-items-center rounded-md border border-dark-border bg-dark-bg2 text-dark-text2 transition-colors hover:border-indigo-500/40 hover:bg-dark-bg3 hover:text-indigo-300"><Plus size={13} /></button></div>}<div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1 custom-scrollbar">{category.tags.map(tag => <label key={tag.id} className={`flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${tag.selected ? selectedClass : "border-dark-border bg-dark-bg2 hover:bg-dark-bg3"}`}><input type="checkbox" disabled={!canEdit} checked={tag.selected} onChange={event => update(category.id, { tags: category.tags.map(item => item.id === tag.id ? { ...item, selected: event.target.checked } : item) })} className="h-3.5 w-3.5 shrink-0 accent-emerald-500" /><span className="min-w-0 flex-1 truncate">{tag.label}</span>{canEdit && <button type="button" onClick={event => { event.preventDefault(); update(category.id, { tags: category.tags.filter(item => item.id !== tag.id) }); }} className="text-dark-text3 hover:text-red-400"><Trash2 size={11} /></button>}</label>)}{!category.tags.length && <div className="rounded-lg border border-dashed border-dark-border p-4 text-center text-[10px] text-dark-text3">Add a custom tag above.</div>}</div></article>; })}</div>
  </section>;
}

const LegacyStyleHubRowTags = RowTagsPanel;

function RowNotesPanel({ value, canEdit, onChange }: { value: ContentValue; canEdit: boolean; onChange: (value: ContentValue) => void }) {
  const [draft, setDraft] = useState("");
  const notes: Array<{ id: string; text: string }> = Array.isArray(value.notes) ? value.notes : [];
  const commit = (next: Array<{ id: string; text: string }>) => onChange({ ...value, notes: next });
  const add = () => { const text = draft.trim(); if (!text) return; commit([...notes, { id: `note-${Date.now()}`, text }]); setDraft(""); };
  return <section className="flex h-full min-h-0 flex-col rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><div className="mb-3 flex items-center gap-2 border-b border-slate-200 pb-3 dark:border-dark-border"><span className="grid h-8 w-8 place-items-center rounded-lg border border-amber-400/40 bg-amber-500/10 text-amber-500"><NotebookText size={15} /></span><div><h3 className="text-xs font-bold text-slate-900 dark:text-dark-text">Notes</h3><p className="text-[10px] text-slate-500 dark:text-dark-text3">Saved automatically for this row</p></div><span className="ml-auto rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-500 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3">{notes.length}</span></div><div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 custom-scrollbar">{notes.map(note => <article key={note.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-dark-border dark:bg-dark-bg/45"><div className="flex gap-2">{canEdit ? <textarea value={note.text} onChange={event => commit(notes.map(item => item.id === note.id ? { ...item, text: event.target.value } : item))} rows={3} className="min-w-0 flex-1 resize-y bg-transparent text-xs leading-5 text-slate-700 outline-none dark:text-dark-text2" /> : <p className="min-w-0 flex-1 whitespace-pre-wrap text-xs leading-5 text-slate-700 dark:text-dark-text2">{note.text}</p>}{canEdit && <button type="button" onClick={() => commit(notes.filter(item => item.id !== note.id))} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-500/10"><Trash2 size={12} /></button>}</div></article>)}{!notes.length && <div className="grid h-28 place-items-center rounded-xl border border-dashed border-slate-300 text-xs text-slate-400 dark:border-dark-border dark:text-dark-text3">No notes added yet.</div>}</div>{canEdit && <div className="mt-3 flex shrink-0 gap-2 border-t border-slate-200 pt-3 dark:border-dark-border"><textarea value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); add(); } }} rows={2} className="input-field min-w-0 flex-1 resize-none p-2 text-xs" placeholder="Write a note…" /><button type="button" onClick={add} disabled={!draft.trim()} className="inline-flex shrink-0 items-center gap-1.5 self-end rounded-lg border border-amber-400/50 bg-amber-500/10 px-3 py-2 text-xs font-bold text-amber-700 hover:bg-amber-500/15 disabled:opacity-40 dark:text-amber-300"><Plus size={13} />Add note</button></div>}</section>;
}

function CollectionNotesPanel({ value, canEdit, onChange }: { value: ContentValue; canEdit: boolean; onChange: (value: ContentValue) => void }) {
  type RowNote = { id: string; text: string; createdAt?: string; author?: string };
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const notes: RowNote[] = Array.isArray(value.notes) ? value.notes.map((note: any, index: number) => ({ id: String(note.id || `note-${index}`), text: String(note.text || ""), createdAt: note.createdAt ? String(note.createdAt) : undefined, author: note.author ? String(note.author) : undefined })) : [];
  const commit = (next: RowNote[]) => onChange({ ...value, notes: next });
  const add = () => { const text = draft.trim(); if (!text) return; commit([...notes, { id: `note-${Date.now()}`, text, createdAt: new Date().toISOString(), author: "You" }]); setDraft(""); };
  const noteTime = (note: RowNote) => {
    const idTime = Number(note.id.match(/note-(\d{10,})/)?.[1] || 0);
    const date = note.createdAt ? new Date(note.createdAt) : idTime ? new Date(idTime) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Saved note";
  };
  const avatarTones = ["bg-indigo-100 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300", "bg-emerald-100 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-300", "bg-sky-100 text-sky-600 dark:bg-sky-500/20 dark:text-sky-300"];
  return <section className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
    <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 pb-3 dark:border-dark-border"><span className="grid h-9 w-9 place-items-center rounded-lg border border-amber-300 bg-amber-50 text-amber-700 shadow-sm dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-300"><NotebookText size={16} /></span><div className="min-w-0"><h3 className="text-xs font-bold text-slate-950 dark:text-dark-text">Notes</h3><p className="mt-0.5 text-[9px] text-slate-500 dark:text-dark-text3">Saved automatically for this row</p></div><span className="ml-auto rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[9px] font-bold text-slate-500 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3">{notes.length}</span></div>
    <div className="mt-3 grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(260px,0.8fr)_minmax(0,1.2fr)]">
      {canEdit && <div className="flex min-h-0 flex-col rounded-xl border border-amber-200 bg-amber-50/40 p-3 dark:border-amber-500/25 dark:bg-amber-500/5"><label className="mb-2 text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:text-amber-300">Add a note</label><textarea value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); add(); } }} rows={4} className="input-field h-20 min-h-20 w-full resize-none p-3 text-xs" placeholder="Write a note..." /><div className="mt-2 flex items-center justify-between gap-3"><span className="text-[9px] text-slate-400">Ctrl + Enter to add</span><button type="button" onClick={add} disabled={!draft.trim()} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-4 text-xs font-bold text-amber-800 shadow-sm transition-colors hover:border-amber-400 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/15"><Plus size={13} />Add note</button></div></div>}
      <div className={`min-h-0 space-y-2 overflow-y-auto pr-1 custom-scrollbar ${canEdit ? "" : "lg:col-span-2"}`}>{notes.map((note, index) => { const author = note.author || "Note"; const initial = author.trim().charAt(0).toUpperCase() || "N"; return <article key={note.id} className="flex min-h-14 items-start gap-3 rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2 shadow-sm dark:border-dark-border dark:bg-dark-bg/45"><span className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-bold ${avatarTones[index % avatarTones.length]}`}>{initial}</span><div className="min-w-0 flex-1">{editingId === note.id ? <textarea autoFocus value={note.text} onChange={event => commit(notes.map(item => item.id === note.id ? { ...item, text: event.target.value } : item))} onBlur={() => setEditingId(null)} onKeyDown={event => { if (event.key === "Escape") setEditingId(null); }} rows={2} className="input-field w-full resize-y p-2 text-xs" /> : <p className="whitespace-pre-wrap break-words text-[11px] font-semibold leading-5 text-slate-800 dark:text-dark-text2">{note.text || "Untitled note"}</p>}<p className="mt-1 text-[8px] text-slate-400 dark:text-dark-text3">{noteTime(note)}</p></div>{canEdit && <div className="flex shrink-0 items-center gap-1.5"><button type="button" aria-label="Edit note" onClick={() => setEditingId(note.id)} className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200 bg-white text-slate-500 shadow-sm hover:border-indigo-200 hover:text-indigo-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:text-indigo-300"><Pencil size={12} /></button><button type="button" aria-label="Delete note" onClick={() => commit(notes.filter(item => item.id !== note.id))} className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200 bg-white text-slate-400 shadow-sm hover:border-red-200 hover:bg-red-50 hover:text-red-500 dark:border-dark-border dark:bg-dark-bg3 dark:hover:border-red-500/30 dark:hover:bg-red-500/10"><Trash2 size={12} /></button></div>}</article>; })}{!notes.length && <div className="grid h-full min-h-28 place-items-center rounded-xl border border-dashed border-slate-300 text-xs text-slate-400 dark:border-dark-border dark:text-dark-text3">No notes added yet.</div>}</div>
    </div>
  </section>;
}

function BackendWorkTab({ recordKey, contextLabel, users, canEdit }: { recordKey: string; contextLabel: string; users: DirectoryUser[]; canEdit: boolean }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!error) return; const timer = window.setTimeout(() => setError(""), 5000); return () => window.clearTimeout(timer); }, [error]);
  const [title, setTitle] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [dueDate, setDueDate] = useState("");
  const load = async () => {
    setLoading(true); setError("");
    try { const response = await taskApi.list({ limit: 1000 }); setTasks(response.tasks.filter(task => task.source_system === "custom_page" && task.source_record_id === recordKey)); }
    catch { setError("Assigned work is temporarily unavailable. Please try again."); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [recordKey]);
  const create = async () => {
    if (title.trim().length < 3) return;
    setSaving(true); setError("");
    try {
      const task = await taskApi.create({ title: title.trim(), description: `Assigned from ${contextLabel}`, assignee_id: assigneeId ? Number(assigneeId) : null, due_date: dueDate || null, priority: "Medium", source_system: "custom_page", source_record_id: recordKey, tag_system: "Custom Page" });
      setTasks(current => [task, ...current]); setTitle(""); setDueDate("");
    } catch { setError("We couldn't create the task. Please try again."); }
    finally { setSaving(false); }
  };
  return <section className="flex h-full min-h-0 flex-col rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><div className="mb-3 flex items-center gap-2"><ClipboardList size={15} className="text-indigo-500" /><h3 className="text-xs font-bold uppercase tracking-wide">Assigned work</h3><span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-bold text-indigo-400">{tasks.length}</span></div>{error && <div className="mb-3 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-400">{error}</div>}{canEdit && <div className="mb-4 grid gap-2 rounded-xl border border-dark-border bg-dark-bg/40 p-3 md:grid-cols-[minmax(220px,1fr)_220px_150px_auto]"><input value={title} onChange={event => setTitle(event.target.value)} onKeyDown={event => { if (event.key === "Enter") void create(); }} className="input-field h-9 text-xs" placeholder="Task title" /><select value={assigneeId} onChange={event => setAssigneeId(event.target.value)} className="input-field h-9 text-xs"><option value="">Unassigned</option>{users.map(user => <option key={user.id} value={user.id}>{user.name}{user.email ? ` · ${user.email}` : ""}</option>)}</select><input type="date" value={dueDate} onChange={event => setDueDate(event.target.value)} className="input-field h-9 text-xs" /><button type="button" disabled={saving || title.trim().length < 3} onClick={() => void create()} className="btn-primary h-9">{saving ? <SkBlock width={13} height={13} /> : <Plus size={13} />}Assign</button></div>}<div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">{loading ? <WorkspaceRecordSkeleton name="record tasks" layout="split" /> : tasks.length ? <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">{tasks.map(task => <article key={task.id} className="rounded-xl border border-dark-border bg-dark-bg2 p-3"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><div className="truncate text-xs font-bold">{task.title}</div><div className="mt-1 text-[10px] text-dark-text3">{task.display_id} · {task.assignee_name || "Unassigned"}</div></div><span className="shrink-0 rounded-full border border-indigo-500/25 bg-indigo-500/10 px-2 py-0.5 text-[9px] font-bold text-indigo-300">{task.status}</span></div>{task.due_date && <div className="mt-2 text-[10px] text-dark-text3"><CalendarDays size={11} className="mr-1 inline" />Due {task.due_date}</div>}</article>)}</div> : <div className="grid h-32 place-items-center rounded-xl border border-dashed border-dark-border text-xs text-dark-text3">No work assigned to this row yet.</div>}</div></section>;
}

function CollectionWorkBoard({ recordKey, contextLabel, row, canEdit }: { recordKey: string; contextLabel: string; row: SheetRow; canEdit: boolean }) {
  const sourceMarker = `Custom Page: ${recordKey}`;
  const titleHeader = Object.keys(row).find(header => /(^|\s)(name|title|product|collection|order|tracking)(\s|$)/i.test(header) && String(row[header] || "").trim()) || Object.keys(row).find(header => header !== "_row_id" && String(row[header] || "").trim());
  const rowTitle = titleHeader ? String(row[titleHeader]) : "Custom page row";
  const [orders, setOrders] = useState<WorkOrderOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => { if (!error) return; const timer = window.setTimeout(() => setError(""), 5000); return () => window.clearTimeout(timer); }, [error]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const load = async () => {
    setLoading(true); setError("");
    try { setOrders(await api.workOrders.list({ include_archived: false, imported_from: sourceMarker })); }
    catch { setError("Work orders are temporarily unavailable. Please try again."); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [sourceMarker]);
  const updateStatus = async (id: number, status: string) => { await api.workOrders.updateStatus(id, { status }); await load(); };
  const updatePriority = async (id: number, priority: string) => { await api.workOrders.update(id, { priority }); await load(); };
  return <section className="flex h-full min-h-0 flex-col rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2">
    <div className="mb-4 flex shrink-0 flex-wrap items-center gap-3"><span className="grid h-9 w-9 place-items-center rounded-xl border border-amber-400/40 bg-amber-500/10 text-amber-400"><ClipboardList size={15} /></span><h3 className="text-xs font-bold uppercase tracking-wide text-amber-800 dark:text-amber-300">{contextLabel} work orders</h3><span className="rounded-full border border-amber-400/40 bg-amber-500/10 px-2.5 py-1 text-[10px] font-bold text-amber-700 dark:text-amber-300">{orders.length} linked</span><span className="h-px min-w-8 flex-1 bg-gradient-to-r from-amber-400/40 to-transparent" />{canEdit && <button type="button" onClick={() => setAssignOpen(true)} className="btn-primary h-10 px-4"><ClipboardList size={13} />Assign Work Order</button>}</div>
    {error && <div className="mb-3 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-400">{error}</div>}
    <div className="min-h-0 flex-1 overflow-hidden">{loading ? <WorkspaceRecordSkeleton name="record work orders" layout="split" /> : <WorkOrderKanban workOrders={orders} isAdmin canEdit={canEdit} sourceKey={recordKey} embedded onSelectWorkOrder={setSelectedId} onStatusChange={updateStatus} onPriorityChange={updatePriority} onUpdated={() => void load()} />}</div>
    {assignOpen && <CollectionWorkOrderModal collection={{ name: rowTitle, collectionId: recordKey, handle: String(row[Object.keys(row).find(header => /handle|slug/i.test(header)) || ""] || ""), url: String(row[Object.keys(row).find(header => /url|website|link/i.test(header)) || ""] || "") }} entityLabel={contextLabel} sourceMarker={sourceMarker} canEdit={canEdit} onClose={() => setAssignOpen(false)} onSuccess={workOrder => setOrders(current => [workOrder, ...current.filter(item => item.id !== workOrder.id)])} />}
    {selectedId !== null && <WorkOrderDetail workOrderId={selectedId} isAdmin canEdit={canEdit} onClose={() => setSelectedId(null)} onUpdated={() => void load()} />}
  </section>;
}

export function ContentEditor({ content, row, rows, value, colorRules = [], accountUsers, canEdit, onChange, backendWorkKey = "", contextLabel = "row", collectionStyle = false, loadTagCatalog, saveTagCatalog, showTagSheetNote = true, attachmentKind = "image", deleteUploadsOnRemove = true }: { content: RowModalContentCustomization; row: SheetRow; rows: SheetRow[]; value: ContentValue; colorRules?: ColumnColorRule[]; accountUsers: DirectoryUser[]; canEdit: boolean; onChange: (value: ContentValue) => void; backendWorkKey?: string; contextLabel?: string; collectionStyle?: boolean; showTagSheetNote?: boolean; attachmentKind?: "image" | "link"; deleteUploadsOnRemove?: boolean; loadTagCatalog?: () => Promise<SheetTagCatalog>; saveTagCatalog?: (categories: SheetTagCategory[], selectedTags: string[], previousCategoryNames: string[]) => Promise<SheetTagCatalog> }) {
  const title = content.label || choiceFor(content.kind).label;
  const inputClass = "input-field h-9 w-full disabled:cursor-not-allowed disabled:opacity-65";
  const [tagCategoryDraft, setTagCategoryDraft] = useState("");
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [noteDraft, setNoteDraft] = useState("");
  const [taskDraft, setTaskDraft] = useState("");
  const [taskAssigneeId, setTaskAssigneeId] = useState("");
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadError, setUploadError] = useState("");
  useEffect(() => { if (!uploadError) return; const timer = window.setTimeout(() => setUploadError(""), 5000); return () => window.clearTimeout(timer); }, [uploadError]);
  const [fieldEditing, setFieldEditing] = useState(false);
  const [fieldPreviewOpen, setFieldPreviewOpen] = useState(false);
  const [fieldPreviewZoom, setFieldPreviewZoom] = useState(1);
  const [fieldImageIndex, setFieldImageIndex] = useState(0);
  if (content.kind === "field") {
    const current = String(value.value ?? row[content.source_column] ?? "");
    const matched = colorRules.find(rule => rule.value.trim().toLocaleLowerCase() === current.trim().toLocaleLowerCase());
    const toneClass = matched?.color === "red" ? "border-red-500/50 bg-red-500/10" : matched?.color === "yellow" ? "border-amber-500/50 bg-amber-500/10" : matched?.color === "green" ? "border-emerald-500/50 bg-emerald-500/10" : matched?.color === "blue" ? "border-blue-500/50 bg-blue-500/10" : matched?.color === "purple" ? "border-purple-500/50 bg-purple-500/10" : matched?.color === "gray" ? "border-slate-500/50 bg-slate-500/10" : "";
    if (collectionStyle) {
      const isUrl = /^(https?:\/\/|www\.)/i.test(current);
      const isImageUrl = isUrl && (/image|photo|thumbnail|picture/i.test(content.source_column) || /\.(png|jpe?g|gif|webp|avif|svg)(?:[?#].*)?$/i.test(current));
      const imageSources = isImageUrl ? (current.match(/(?:https?:\/\/|www\.)[^\s,;|"'<>\]\)]+/gi) || [current]).map(url => mediaSrc(safeUrl(url))) : [];
      const safeImageIndex = imageSources.length ? fieldImageIndex % imageSources.length : 0;
      const imageSource = imageSources[safeImageIndex] || "";
      const trend = trendForValue(content.source_column, current);
      const FieldIcon = isImageUrl ? ImageIcon : iconForField(content.source_column, current);
      const fieldKey = content.source_column.toLowerCase();
      const fieldTone = isImageUrl ? { icon: "border-rose-200 bg-rose-100 text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300", chip: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" }
        : isUrl ? { icon: "border-sky-200 bg-sky-100 text-sky-600 dark:border-sky-500/30 dark:bg-sky-500/15 dark:text-sky-300", chip: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300" }
          : /channel|store|vendor|brand/.test(fieldKey) ? { icon: "border-violet-200 bg-violet-100 text-violet-600 dark:border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-300", chip: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300" }
            : /order|number|amount|price|cost|total/.test(fieldKey) ? { icon: "border-emerald-200 bg-emerald-100 text-emerald-600 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300", chip: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" }
              : { icon: "border-indigo-200 bg-indigo-100 text-indigo-600 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300", chip: "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300" };
      const statusHeader = Object.keys(row).find(header => /status|state/i.test(header) && String(row[header] || "").trim());
      const chipLabel = /tracking/.test(fieldKey) && statusHeader ? String(row[statusHeader]) : isImageUrl ? "Product image" : /website|domain/.test(fieldKey) ? "Store website" : /channel|store/.test(fieldKey) ? "Sales channel" : /order/.test(fieldKey) ? "Order ID" : inputTypeForField(content.source_column, current) === "date" ? "Date" : choiceFor("field").label;
      if (isImageUrl) return <><div data-content-kind="field" data-image-only="true" className="relative h-full w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100 shadow-sm dark:border-dark-border dark:bg-dark-bg3"><button type="button" onClick={event => { event.stopPropagation(); setFieldPreviewZoom(1); setFieldPreviewOpen(true); }} className="block h-full w-full cursor-zoom-in" title="Open image preview"><img src={imageSource} alt={content.source_column} className="h-full w-full object-cover" /></button>{imageSources.length > 1 && <><span className="absolute left-2 top-2 rounded-full border border-white/60 bg-white/90 px-2 py-0.5 text-[9px] font-bold text-slate-900 shadow-sm">{safeImageIndex + 1}/{imageSources.length}</span><button type="button" aria-label="Previous image" onClick={event => { event.stopPropagation(); setFieldImageIndex(index => (index - 1 + imageSources.length) % imageSources.length); }} className="absolute left-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full border border-white/70 bg-white/90 text-slate-800 shadow-md hover:bg-white"><ChevronLeft size={14} /></button><button type="button" aria-label="Next image" onClick={event => { event.stopPropagation(); setFieldImageIndex(index => (index + 1) % imageSources.length); }} className="absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full border border-white/70 bg-white/90 text-slate-800 shadow-md hover:bg-white"><ChevronRight size={14} /></button></>}</div>{fieldPreviewOpen && createPortal(<div className="fixed inset-0 z-[11000] grid place-items-center bg-slate-950/20 p-6 backdrop-blur-md" onMouseDown={() => setFieldPreviewOpen(false)}><div className="relative inline-flex max-h-[82vh] max-w-[86vw] items-center justify-center overflow-hidden rounded-xl shadow-2xl" onMouseDown={event => event.stopPropagation()}><img src={imageSource} alt={content.source_column} draggable={false} onWheel={event => { event.preventDefault(); event.stopPropagation(); setFieldPreviewZoom(value => Math.min(4, Math.max(1, value + (event.deltaY < 0 ? 0.2 : -0.2)))); }} style={{ transform: `scale(${fieldPreviewZoom})` }} className="block max-h-[82vh] max-w-[86vw] select-none object-contain transition-transform duration-100" />{imageSources.length > 1 && <><button type="button" aria-label="Previous image" onClick={() => { setFieldImageIndex(index => (index - 1 + imageSources.length) % imageSources.length); setFieldPreviewZoom(1); }} className="absolute left-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full border border-white/25 bg-slate-950/55 text-white shadow-lg hover:bg-slate-950/75"><ChevronLeft size={16} /></button><button type="button" aria-label="Next image" onClick={() => { setFieldImageIndex(index => (index + 1) % imageSources.length); setFieldPreviewZoom(1); }} className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full border border-white/25 bg-slate-950/55 text-white shadow-lg hover:bg-slate-950/75"><ChevronRight size={16} /></button></>}</div></div>, document.body)}</>;
      return <><div data-content-kind="field" className={`relative flex h-full min-h-0 overflow-hidden rounded-xl border border-slate-200 bg-gradient-to-br from-white to-slate-50/80 p-3 pr-20 shadow-sm transition-all hover:-translate-y-px hover:border-slate-300 hover:shadow-md dark:border-dark-border dark:from-dark-bg2 dark:to-dark-bg3/50 ${toneClass}`} onDoubleClick={() => canEdit && setFieldEditing(true)}>
        {isImageUrl ? <button type="button" onClick={event => { event.stopPropagation(); setFieldPreviewZoom(1); setFieldPreviewOpen(true); }} className="h-full w-20 shrink-0 cursor-zoom-in overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm hover:border-rose-300 dark:border-dark-border dark:bg-dark-bg3" title="Open image preview"><img src={imageSource} alt={content.source_column} className="h-full w-full object-contain" /></button> : <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${fieldTone.icon}`}><FieldIcon size={19} /></span>}
        <div className="ml-3 min-w-0 flex-1"><div className="truncate text-[10px] font-semibold text-slate-500 dark:text-dark-text3">{content.source_column}</div>{fieldEditing ? <input autoFocus value={current} onChange={event => onChange({ value: event.target.value })} onBlur={() => setFieldEditing(false)} onKeyDown={event => { if (event.key === "Enter" || event.key === "Escape") setFieldEditing(false); }} className="input-field mt-1 h-8 w-full min-w-0 text-xs" /> : isImageUrl ? <div className="mt-2 text-xs font-bold text-slate-900 dark:text-dark-text">Image preview</div> : isUrl ? <a href={safeUrl(current)} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()} className="mt-1 inline-flex min-w-0 items-center gap-1 text-xs font-bold text-blue-600 underline decoration-blue-300 underline-offset-2 hover:text-blue-700 dark:text-blue-300"><ExternalLink size={13} className="shrink-0" /><span className="truncate">Open Link</span></a> : trend ? <span className={`mt-1 inline-flex rounded-full border px-2 py-0.5 text-xs font-bold ${trend === "positive" ? "border-emerald-300 bg-emerald-50 text-emerald-700" : trend === "negative" ? "border-red-300 bg-red-50 text-red-700" : "border-slate-300 bg-slate-50 text-slate-600"}`}>{trend === "positive" && !current.startsWith("+") ? "+" : ""}{current || "0"}</span> : <div className={`mt-1 truncate text-xs font-bold ${current ? "text-slate-950 dark:text-dark-text" : "italic text-slate-400"}`} title={current}>{current || "No value"}</div>}<span className={`mt-2 inline-flex max-w-full truncate rounded-full px-2.5 py-1 text-[9px] font-semibold ${fieldTone.chip}`}>{chipLabel}</span></div>
        <div className="absolute right-3 top-3 flex items-center gap-1"><button type="button" disabled={!current} title="Copy value" onClick={event => { event.stopPropagation(); if (current) void navigator.clipboard?.writeText(current); }} className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200/80 bg-white/90 text-slate-500 shadow-sm hover:border-slate-300 hover:text-slate-900 disabled:opacity-35 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:text-dark-text"><Copy size={13} /></button>{canEdit && !fieldEditing && <button type="button" title="Edit field" onClick={() => setFieldEditing(true)} className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200/80 bg-white/90 text-slate-500 shadow-sm hover:border-indigo-200 hover:text-indigo-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:text-indigo-300"><Pencil size={13} /></button>}</div>
      </div>{fieldPreviewOpen && isImageUrl && createPortal(<div className="fixed inset-0 z-[11000] grid place-items-center bg-slate-950/20 p-6 backdrop-blur-md" onMouseDown={() => setFieldPreviewOpen(false)}><div className="inline-flex max-h-[82vh] max-w-[86vw] items-center justify-center overflow-hidden rounded-xl shadow-2xl" onMouseDown={event => event.stopPropagation()}><img src={imageSource} alt={content.source_column} draggable={false} onWheel={event => { event.preventDefault(); event.stopPropagation(); setFieldPreviewZoom(value => Math.min(4, Math.max(1, value + (event.deltaY < 0 ? 0.2 : -0.2)))); }} style={{ transform: `scale(${fieldPreviewZoom})` }} className="block max-h-[82vh] max-w-[86vw] select-none object-contain transition-transform duration-100" /></div></div>, document.body)}</>;
    }
    return <FieldShell title={title} kind="field"><div className="truncate text-[9px] font-bold uppercase tracking-wide text-dark-text3">{content.source_column}</div><input disabled={!canEdit} value={current} onChange={event => onChange({ value: event.target.value })} className={`input-field mt-2 h-9 w-full min-w-0 max-w-full disabled:opacity-65 ${toneClass}`} placeholder={`Enter ${content.source_column}`} /></FieldShell>;
  }
  if (content.kind === "details") return <FieldShell title={title} kind="details"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Object.entries(row).filter(([key]) => key !== "_row_id").map(([key, item]) => <div key={key} className="rounded-xl border border-slate-200 bg-white p-3 dark:border-indigo-500/20 dark:bg-dark-bg2"><div className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[9px] font-bold uppercase tracking-wide text-indigo-700 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300"><LayoutGrid size={10} className="shrink-0" /><span className="truncate">{key}</span></div><div className="mt-2 break-words text-xs font-medium text-slate-800 dark:text-dark-text2">{item || "—"}</div></div>)}</div></FieldShell>;

  if (content.kind === "notes") {
    if (collectionStyle || content.id === "builtin-notes") return <CollectionNotesPanel value={value} canEdit={canEdit} onChange={onChange} />;
    const legacyNote = String(value.value || "").trim();
    const notes: Array<{ id: string; text: string }> = Array.isArray(value.notes) ? value.notes.map((note: any, index: number) => ({ id: String(note.id || `note-${index}`), text: String(note.text || "") })) : legacyNote ? [{ id: "legacy-note", text: legacyNote }] : [];
    const commit = (next: Array<{ id: string; text: string }>) => onChange({ notes: next });
    const addNote = () => { const text = noteDraft.trim(); if (!text) return; commit([...notes, { id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text }]); setNoteDraft(""); };
    return <FieldShell title={title} kind="notes"><div className="space-y-2">{notes.map(note => <div key={note.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-dark-border dark:bg-dark-bg2">{canEdit ? <textarea rows={2} value={note.text} onChange={event => commit(notes.map(item => item.id === note.id ? { ...item, text: event.target.value } : item))} className="input-field w-full resize-none p-2 text-xs" /> : <p className="whitespace-pre-wrap text-xs text-slate-700 dark:text-dark-text2">{note.text}</p>}{canEdit && <div className="mt-1 flex justify-end"><button type="button" onClick={() => commit(notes.filter(item => item.id !== note.id))} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-500/10"><Trash2 size={12} /></button></div>}</div>)}{!notes.length && <p className="py-2 text-center text-[10px] text-slate-400 dark:text-dark-text3">No notes yet.</p>}</div>{canEdit && <div className="mt-2 flex shrink-0 gap-2"><textarea rows={2} value={noteDraft} onChange={event => setNoteDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); addNote(); } }} className="input-field min-w-0 flex-1 resize-none p-2 text-xs" placeholder="Add another note" /><button type="button" onClick={addNote} className="btn-primary shrink-0 self-end"><Plus size={13} />Add</button></div>}</FieldShell>;
  }

  if (["text", "number", "url", "status", "metric"].includes(content.kind)) {
    const current = String(value.value ?? (content.source_column ? row[content.source_column] : "") ?? "");
    return <FieldShell title={title} kind={content.kind}>
      {content.kind === "status" ? <div className="flex flex-wrap gap-2">{["Not started", "In progress", "Blocked", "Complete"].map(status => <button key={status} type="button" disabled={!canEdit} onClick={() => onChange({ value: status })} className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${current === status ? "border-indigo-500 bg-indigo-500/15 text-indigo-300" : "border-dark-border bg-dark-bg2 text-dark-text2 hover:border-indigo-500/40"}`}>{status}</button>)}</div> : <input disabled={!canEdit} type={content.kind === "number" || content.kind === "metric" ? "number" : content.kind === "url" ? "url" : "text"} value={current} onChange={event => onChange({ value: event.target.value })} className={inputClass} placeholder={content.kind === "url" ? "https://example.com" : `Enter ${title.toLowerCase()}`} />}
      {content.kind === "metric" && <div className="mt-5 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-5 text-center"><div className="text-[9px] font-bold uppercase text-dark-text3">Current metric</div><div className="mt-1 text-xl font-bold tabular-nums">{current === "" ? "—" : Number(current).toLocaleString()}</div></div>}
      {content.kind === "url" && current.trim() && <a href={safeUrl(current)} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-indigo-400 hover:underline"><ExternalLink size={12} />Open URL</a>}
    </FieldShell>;
  }

  if (content.kind === "tags") {
    if (collectionStyle || content.id === "builtin-tags") return <SheetTagsPanel value={value} canEdit={canEdit} onChange={onChange} loadTagCatalog={loadTagCatalog} saveTagCatalog={saveTagCatalog} />;
    const legacyTags = Array.isArray(value.tags) ? value.tags.map(String) : content.source_column ? String(row[content.source_column] || "").split(",").map(item => item.trim()).filter(Boolean) : [];
    const categories: TagBoardCategory[] = Array.isArray(value.tagCategories)
      ? value.tagCategories.map((category: any) => ({ id: String(category.id), name: String(category.name || "Untitled category"), tags: Array.isArray(category.tags) ? category.tags.map((tag: any) => ({ id: String(tag.id), label: String(tag.label || ""), selected: tag.selected !== false })) : [] }))
      : legacyTags.length ? [{ id: "imported-tags", name: "Tags", tags: legacyTags.map((tag, index) => ({ id: `legacy-${index}`, label: tag, selected: true })) }] : [];
    const commit = (next: TagBoardCategory[]) => onChange({ tagCategories: next });
    const addCategory = () => { const name = tagCategoryDraft.trim(); if (!name || categories.some(category => category.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return; commit([...categories, { id: `tag-category-${Date.now()}`, name, tags: [] }]); setTagCategoryDraft(""); };
    const updateCategory = (categoryId: string, changes: Partial<TagBoardCategory>) => commit(categories.map(category => category.id === categoryId ? { ...category, ...changes } : category));
    const addTag = (category: TagBoardCategory) => { const label = String(tagDrafts[category.id] || "").trim(); if (!label || category.tags.some(tag => tag.label.toLocaleLowerCase() === label.toLocaleLowerCase())) return; updateCategory(category.id, { tags: [...category.tags, { id: `tag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, label, selected: true }] }); setTagDrafts(current => ({ ...current, [category.id]: "" })); };
    const tones = ["border-cyan-400/40 text-cyan-500", "border-indigo-400/50 text-indigo-500", "border-emerald-400/50 text-emerald-600", "border-violet-400/50 text-violet-500", "border-amber-400/50 text-amber-600", "border-rose-400/50 text-rose-500"];
    const selectedCount = categories.reduce((total, category) => total + category.tags.filter(tag => tag.selected).length, 0);
    return <FieldShell title={title} kind={content.kind}>
      {showTagSheetNote && <TagSheetNote />}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div><div className="text-[10px] font-semibold text-dark-text2">{categories.length} categor{categories.length === 1 ? "y" : "ies"} · {selectedCount} selected</div><p className="mt-0.5 text-[9px] text-dark-text3">Create your own categories and tags for this row.</p></div>{canEdit && <div className="flex min-w-[260px] gap-2"><input value={tagCategoryDraft} onChange={event => setTagCategoryDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addCategory(); } }} className={inputClass} placeholder="New category name" /><button type="button" onClick={addCategory} className="btn-primary shrink-0"><Plus size={13} />Category</button></div>}</div>
      {!categories.length ? <div className="flex min-h-36 flex-col items-center justify-center rounded-xl border border-dashed border-dark-border bg-dark-bg2/50 px-5 text-center"><Tags size={22} className="text-indigo-400" /><div className="mt-2 text-xs font-bold">No tag categories yet</div><p className="mt-1 text-[10px] text-dark-text3">Add a category, then create as many custom tags as needed.</p></div> : <div className="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] items-start gap-3">{categories.map((category, categoryIndex) => { const tone = tones[categoryIndex % tones.length]; return <section key={category.id} className="min-w-0 rounded-xl border border-dark-border bg-dark-bg2/70 p-3"><div className="mb-3 flex items-center gap-2 border-b border-dark-border/70 pb-2">{canEdit ? <input value={category.name} onChange={event => updateCategory(category.id, { name: event.target.value })} className={`h-7 min-w-0 flex-1 bg-transparent text-xs font-bold outline-none ${tone.split(" ").slice(1).join(" ")}`} aria-label="Category name" /> : <h4 className={`min-w-0 flex-1 truncate text-xs font-bold ${tone.split(" ").slice(1).join(" ")}`}>{category.name}</h4>}{canEdit && <button type="button" title="Delete category" onClick={() => commit(categories.filter(item => item.id !== category.id))} className="rounded-md p-1.5 text-dark-text3 hover:bg-red-500/10 hover:text-red-400"><Trash2 size={12} /></button>}</div><div className="space-y-1.5">{category.tags.map(tag => <div key={tag.id} className={`flex min-w-0 items-center gap-2 rounded-lg border bg-dark-bg px-2.5 py-2 ${tone.split(" ")[0]}`}><input type="checkbox" disabled={!canEdit} checked={tag.selected} onChange={event => updateCategory(category.id, { tags: category.tags.map(item => item.id === tag.id ? { ...item, selected: event.target.checked } : item) })} className="h-3.5 w-3.5 shrink-0 accent-indigo-500" /><span className="min-w-0 flex-1 truncate text-[11px] text-dark-text2" title={tag.label}>{tag.label}</span>{canEdit && <button type="button" title="Delete tag" onClick={() => updateCategory(category.id, { tags: category.tags.filter(item => item.id !== tag.id) })} className="rounded-md border border-red-400/50 bg-red-500/5 p-1.5 text-red-400 hover:bg-red-500/15"><Trash2 size={11} /></button>}</div>)}{!category.tags.length && <div className="rounded-lg border border-dashed border-dark-border px-3 py-4 text-center text-[9px] text-dark-text3">No tags in this category</div>}</div>{canEdit && <div className="mt-2 flex gap-1.5"><input value={tagDrafts[category.id] || ""} onChange={event => setTagDrafts(current => ({ ...current, [category.id]: event.target.value }))} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addTag(category); } }} className="input-field h-8 min-w-0 flex-1 px-2 text-[10px]" placeholder="Add custom tag" /><button type="button" onClick={() => addTag(category)} className="btn-secondary h-8 shrink-0 px-2"><Plus size={12} /></button></div>}</section>; })}</div>}
    </FieldShell>;
  }

  if (content.kind === "analytics") {
    const points: Array<{ label: string; value: string }> = Array.isArray(value.points) ? value.points : content.source_column ? rows.slice(0, 24).map((item, index) => ({ label: String(content.secondary_source_column ? item[content.secondary_source_column] : `Row ${index + 1}`), value: String(item[content.source_column] || "") })) : [];
    const chartType: "bar" | "line" | "pie" = ["bar", "line", "pie"].includes(value.chartType) ? value.chartType : "bar";
    const numeric = points.map(point => parseChartNumber(point.value)).filter(Number.isFinite);
    const max = Math.max(...numeric.map(item => Math.abs(item)), 1);
    const chartPoints = points.map(point => ({ ...point, numeric: parseChartNumber(point.value) })).filter(point => Number.isFinite(point.numeric));
    const lineCoordinates = chartPoints.map((point, index) => `${chartPoints.length === 1 ? 300 : 25 + index * 550 / (chartPoints.length - 1)},${195 - Math.abs(point.numeric) / max * 165}`).join(" ");
    const pieTotal = chartPoints.reduce((sum, point) => sum + Math.abs(point.numeric), 0);
    const colors = ["#6366f1", "#10b981", "#f59e0b", "#ec4899", "#06b6d4", "#8b5cf6", "#f43f5e", "#84cc16"];
    let pieOffset = 0;
    const pieStops = chartPoints.map((point, index) => { const start = pieOffset; pieOffset += pieTotal ? Math.abs(point.numeric) / pieTotal * 100 : 0; return `${colors[index % colors.length]} ${start}% ${pieOffset}%`; }).join(", ");
    return <FieldShell title={title} kind={content.kind}><div className="mb-3 flex flex-wrap items-center gap-2"><span className="mr-1 text-[10px] font-bold uppercase text-dark-text3">Chart type</span>{(["bar", "line", "pie"] as const).map(type => <button key={type} type="button" onClick={() => onChange({ ...value, chartType: type })} className={`rounded-lg border px-3 py-1.5 text-[10px] font-bold capitalize ${chartType === type ? "border-indigo-500 bg-indigo-500/10 text-indigo-400" : "border-dark-border bg-dark-bg2 text-dark-text2 hover:border-indigo-500/30"}`}>{type}</button>)}</div><div className="flex h-52 items-center justify-center rounded-xl border border-dark-border bg-dark-bg2 p-3">{!chartPoints.length ? <div className="max-w-xs text-center"><BarChart3 size={24} className="mx-auto text-indigo-400" /><div className="mt-2 text-xs font-semibold">Ready for connected data</div><div className="mt-1 text-[10px] text-dark-text3">Sheet or API data can be connected to this graph later.</div></div> : chartType === "bar" ? <div className="flex h-full w-full items-end gap-2 pb-5">{chartPoints.map((point, index) => <div key={index} className="flex h-full min-w-0 flex-1 flex-col justify-end text-center"><div title={`${point.label}: ${point.value}`} className="mx-auto w-full max-w-12 rounded-t bg-indigo-500/80" style={{ height: `${Math.max(3, Math.abs(point.numeric) / max * 100)}%` }} /><div className="mt-1 truncate text-[9px] text-dark-text3">{point.label}</div></div>)}</div> : chartType === "line" ? <svg viewBox="0 0 600 220" className="h-full w-full overflow-visible" role="img" aria-label={`${title} line chart`}><line x1="25" y1="195" x2="575" y2="195" stroke="currentColor" className="text-dark-border" /><polyline points={lineCoordinates} fill="none" stroke="#6366f1" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />{chartPoints.map((point, index) => { const x = chartPoints.length === 1 ? 300 : 25 + index * 550 / (chartPoints.length - 1); const y = 195 - Math.abs(point.numeric) / max * 165; return <g key={index}><circle cx={x} cy={y} r="6" fill="#6366f1"><title>{point.label}: {point.value}</title></circle><text x={x} y="214" textAnchor="middle" fontSize="10" fill="currentColor" className="text-dark-text3">{point.label.slice(0, 10)}</text></g>; })}</svg> : <div className="grid w-full grid-cols-[minmax(100px,160px)_1fr] items-center gap-4"><div className="aspect-square w-full rounded-full shadow-inner" style={{ background: `conic-gradient(${pieStops})` }} /><div className="space-y-2">{chartPoints.map((point, index) => <div key={index} className="flex items-center gap-2 text-[10px]"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: colors[index % colors.length] }} /><span className="min-w-0 flex-1 truncate">{point.label}</span><span className="font-bold tabular-nums">{point.value}</span></div>)}</div></div>}</div></FieldShell>;
  }

  if (content.kind === "task") {
    if ((collectionStyle || content.id === "builtin-work-task") && backendWorkKey) return <CollectionWorkBoard recordKey={backendWorkKey} contextLabel={contextLabel} row={row} canEdit={canEdit} />;
    const tasks: Array<{ id: string; text: string; done: boolean; assignee_id?: number | null; assignee_name?: string }> = Array.isArray(value.tasks) ? value.tasks : [];
    const add = () => { if (!taskDraft.trim()) return; const assignee = accountUsers.find(user => String(user.id) === taskAssigneeId); onChange({ tasks: [...tasks, { id: `${Date.now()}`, text: taskDraft.trim(), done: false, assignee_id: assignee?.id ?? null, assignee_name: assignee?.name || "" }] }); setTaskDraft(""); };
    const assign = (taskId: string, selectedId: string) => { const assignee = accountUsers.find(user => String(user.id) === selectedId); onChange({ tasks: tasks.map(item => item.id === taskId ? { ...item, assignee_id: assignee?.id ?? null, assignee_name: assignee?.name || "" } : item) }); };
    const assignees = [{ value: "", label: "Unassigned" }, ...accountUsers.map(user => ({ value: String(user.id), label: user.email ? `${user.name} · ${user.email}` : user.name }))];
    return <FieldShell title={title} kind={content.kind}><div className="space-y-2">{tasks.map(task => <div key={task.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-dark-border dark:bg-dark-bg2"><div className="flex items-center gap-2"><button type="button" disabled={!canEdit} onClick={() => onChange({ tasks: tasks.map(item => item.id === task.id ? { ...item, done: !item.done } : item) })} className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${task.done ? "border-emerald-500 bg-emerald-500 text-white" : "border-dark-border"}`}>{task.done && <Check size={12} />}</button><span className={`min-w-0 flex-1 text-xs ${task.done ? "text-dark-text3 line-through" : ""}`}>{task.text}</span>{canEdit && <button type="button" onClick={() => onChange({ tasks: tasks.filter(item => item.id !== task.id) })} className="text-dark-text3 hover:text-red-400"><Trash2 size={13} /></button>}</div>{canEdit && accountUsers.length ? <CustomDropdown portal ariaLabel={`Assignee for ${task.text}`} value={String(task.assignee_id ?? "")} onChange={value => assign(task.id, value)} className="mt-2 w-full" options={assignees} /> : task.assignee_name && <div className="mt-1.5 text-[9px] font-semibold text-indigo-600 dark:text-indigo-300">Assigned to {task.assignee_name}</div>}</div>)}{!tasks.length && <p className="py-3 text-center text-xs text-dark-text3">No tasks yet.</p>}</div>{canEdit && <div className="mt-2 grid shrink-0 grid-cols-[1fr_auto] gap-2"><input value={taskDraft} onChange={event => setTaskDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }} className={inputClass} placeholder="New task" /><button type="button" onClick={add} className="btn-secondary"><Plus size={13} />Add</button>{accountUsers.length > 0 && <CustomDropdown portal ariaLabel="Assign subtask" value={taskAssigneeId} onChange={setTaskAssigneeId} className="col-span-2 w-full" options={assignees} />}</div>}</FieldShell>;
  }

  if (content.kind === "comparison") return <FieldShell title={title} kind={content.kind}><div className="grid gap-4 md:grid-cols-2">{(["left", "right"] as const).map(side => <div key={side} className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><input disabled={!canEdit} value={String(value[`${side}Label`] || "")} onChange={event => onChange({ ...value, [`${side}Label`]: event.target.value })} className={inputClass} placeholder={side === "left" ? "Before label" : "After label"} /><textarea disabled={!canEdit} rows={6} value={String(value[`${side}Value`] || "")} onChange={event => onChange({ ...value, [`${side}Value`]: event.target.value })} className="input-field mt-3 w-full resize-y p-3 disabled:opacity-65" placeholder="Value or notes" /></div>)}</div></FieldShell>;

  type MediaLink = { id: string; label: string; url: string; mediaType?: "image" | "video" | "link"; mime?: string; origin?: "upload" | "url" };
  const links: MediaLink[] = Array.isArray(value.links) ? value.links : content.source_column && row[content.source_column] ? String(row[content.source_column]).split(/[\n,]+/).map((item, index) => ({ id: `source-${index}`, label: content.label, url: item.trim(), mediaType: mediaKindForUrl(item, content.source_column) || (/youtu(?:\.be|be\.com)/i.test(item) ? "video" as const : "image" as const), origin: "url" as const })).filter(item => item.url) : [];
  const updateLinks = (next: MediaLink[]) => onChange({ ...value, links: next });
  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploadingFiles(true); setUploadError("");
    try {
      const uploaded: MediaLink[] = [];
      for (const file of Array.from(files)) {
        const media = await uploadPanelMedia(file, file.name);
        uploaded.push({ id: media.id, label: media.filename || file.name, url: media.url, mediaType: media.mime.startsWith("video/") ? "video" : "image", mime: media.mime, origin: "upload" });
      }
      updateLinks([...links, ...uploaded]);
    } catch { setUploadError("We couldn't upload that file. Please try again."); }
    finally { setUploadingFiles(false); }
  };
  const removeLink = (link: MediaLink) => {
    const storedId = panelMediaId(link.url);
    if (storedId && deleteUploadsOnRemove) void deletePanelMedia(storedId);
    updateLinks(links.filter(item => item.id !== link.id));
  };
  return <FieldShell title={title} kind="attachment"><div className="space-y-3">{links.map((link, index) => { const kind = link.mediaType || (link.mime?.startsWith("video/") ? "video" : "link"); const embed = kind === "video" ? youtubeEmbed(link.url) : ""; const source = link.url ? mediaSrc(safeUrl(link.url)) : ""; return <div key={link.id} className="grid gap-3 rounded-xl border border-dark-border bg-dark-bg2 p-3 lg:grid-cols-[180px_1fr_auto]"><div className="flex aspect-video items-center justify-center overflow-hidden rounded-lg border border-dark-border bg-dark-bg">{!link.url ? <div className="text-[10px] text-dark-text3">Preview</div> : kind === "image" ? <img src={source} alt={link.label || "Attachment preview"} className="h-full w-full object-cover" /> : kind === "video" ? embed ? <iframe src={embed} title={link.label || "Video preview"} className="h-full w-full" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowFullScreen /> : <video src={source} controls preload="metadata" className="h-full w-full object-contain" /> : <div className="flex flex-col items-center gap-2 text-dark-text3"><Link2 size={20} /><span className="max-w-36 truncate text-[9px]">{link.url}</span></div>}</div><div className="space-y-2"><input disabled={!canEdit} value={link.label} onChange={event => updateLinks(links.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value } : item))} className={inputClass} placeholder="Media name" /><div className="flex gap-2"><input disabled={!canEdit || link.origin === "upload"} value={link.url} onChange={event => updateLinks(links.map((item, itemIndex) => itemIndex === index ? { ...item, url: event.target.value } : item))} className={inputClass} placeholder={attachmentKind === "link" ? "File or sheet URL" : "Image or video URL"} />{link.url.trim() && <a href={source} target="_blank" rel="noreferrer" className="btn-secondary" title="Open media"><ExternalLink size={13} /></a>}</div>{link.origin !== "upload" && <div className="flex items-center gap-1">{(["image", "video", "link"] as const).map(type => <button key={type} type="button" disabled={!canEdit} onClick={() => updateLinks(links.map((item, itemIndex) => itemIndex === index ? { ...item, mediaType: type } : item))} className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[9px] font-bold capitalize ${kind === type ? "border-indigo-500 bg-indigo-500/10 text-indigo-400" : "border-dark-border text-dark-text3 hover:border-indigo-500/30"}`}>{type === "image" ? <ImageIcon size={10} /> : type === "video" ? <Video size={10} /> : <Link2 size={10} />}{type}</button>)}</div>}</div><button type="button" disabled={!canEdit} onClick={() => removeLink(link)} className="h-9 rounded-lg p-2 text-dark-text3 hover:bg-red-500/10 hover:text-red-400"><Trash2 size={14} /></button></div>; })}{!links.length && <div className="rounded-xl border border-dashed border-dark-border py-8 text-center text-xs text-dark-text3">Upload an image or video, or add an external media URL.</div>}</div>{uploadError && <p role="alert" className="mt-3 text-xs text-red-400">{uploadError}</p>}{canEdit && <div className="mt-3 flex flex-wrap gap-2"><label className={`btn-primary inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap ${uploadingFiles ? "pointer-events-none opacity-60" : ""}`}>{uploadingFiles ? <SkBlock width={13} height={13} /> : <Upload size={13} />}{uploadingFiles ? "Uploading..." : "Upload image or video"}<input type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml,video/mp4,video/webm,video/ogg,video/quicktime" className="hidden" onChange={event => { void uploadFiles(event.target.files); event.currentTarget.value = ""; }} /></label><button type="button" onClick={() => updateLinks([...links, { id: `${Date.now()}`, label: "", url: "", mediaType: attachmentKind, origin: "url" }])} className="btn-secondary inline-flex items-center gap-1.5 whitespace-nowrap"><Plus size={13} className="shrink-0" />{attachmentKind === "link" ? "Add file or sheet link" : "Add media URL"}</button></div>}<p className="mt-2 text-[9px] text-dark-text3">Local images and videos up to 25 MB are stored securely. Save changes after uploading.</p></FieldShell>;
}

export function ShippingRowModal({ tabTitle, row, headers, rows, tabs, columnColorRules, canEdit, canConfigure, onClose, onSaveField, onTabsChange, onAddColumn, loadContent, saveStoredContent, loadTagCatalog, saveTagCatalog, contextLabel = "worksheet", embedded = false, showOverview = true, hideTabBar = false, openAddTabOnMount = false, openAddToolOnMount = false, readOnlyHeaders = [], showAddTool = true, uniformBlueTabs = false, collectionStyle = false, showCollectionTags = true, builtinTagsLabel = "Tags", productStyle = false, directInfoEditing = false, overviewColumns, overviewAvailableColumns, kpiColumns, overviewFieldSizes = {}, overviewFieldPositions = {}, onOverviewColumnsChange, onKpiColumnsChange, onOverviewFieldSizesChange, onOverviewFieldPositionsChange, extraTabs = [], extraTabAccent = "teal", overviewContent, overviewActions, keepOverviewMounted = false, initialTabId = "overview", tabLayout: ownTabLayout, templateType, recordTitle, headerContent, footerContent, dialogClassName = "", rowPosition, rowCount, onPreviousRow, onNextRow }: {
  tabTitle: string; row: SheetRow; headers: string[]; rows: SheetRow[]; tabs: RowModalTabCustomization[]; canEdit: boolean; canConfigure: boolean;
  onClose: () => void; onSaveField: (header: string, value: string) => Promise<void>; onTabsChange: (tabs: RowModalTabCustomization[]) => Promise<void>;
  columnColorRules: Record<string, ColumnColorRule[]>; onAddColumn: (name: string, type: "dropdown" | "text" | "date" | "url", options: string[]) => Promise<void>;
  onColumnColorRulesChange: (rules: Record<string, ColumnColorRule[]>) => Promise<void>;
  loadContent?: () => Promise<{ items: Record<string, { value: Record<string, any> }> }>;
  saveStoredContent?: (content: RowModalContentCustomization, value: Record<string, any>) => Promise<unknown>;
  loadTagCatalog?: () => Promise<SheetTagCatalog>;
  saveTagCatalog?: (categories: SheetTagCategory[], selectedTags: string[], previousCategoryNames: string[]) => Promise<SheetTagCatalog>;
  contextLabel?: string;
  embedded?: boolean; showOverview?: boolean; hideTabBar?: boolean; openAddTabOnMount?: boolean; openAddToolOnMount?: boolean; readOnlyHeaders?: string[];
  uniformBlueTabs?: boolean; showAddTool?: boolean; collectionStyle?: boolean; showCollectionTags?: boolean; builtinTagsLabel?: string; productStyle?: boolean; directInfoEditing?: boolean; overviewColumns?: string[]; overviewAvailableColumns?: string[]; kpiColumns?: string[];
  overviewFieldSizes?: Record<string, RowModalInfoCardSize>;
  overviewFieldPositions?: Record<string, RowModalInfoCardPosition>;
  onOverviewColumnsChange?: (columns: string[]) => Promise<unknown> | unknown;
  onKpiColumnsChange?: (columns: string[]) => Promise<unknown> | unknown;
  onOverviewFieldSizesChange?: (sizes: Record<string, RowModalInfoCardSize>) => Promise<unknown> | unknown;
  onOverviewFieldPositionsChange?: (positions: Record<string, RowModalInfoCardPosition>) => Promise<unknown> | unknown;
  extraTabs?: Array<{ id: string; label: string; badge?: ReactNode; icon?: ReactNode; content: ReactNode | ((openTab: (tabId: string) => void) => ReactNode) }>;
  extraTabAccent?: "teal" | "indigo";
  keepOverviewMounted?: boolean;
  overviewContent?: ReactNode | ((openTab: (tabId: string) => void, layout: RowModalInfoLayoutController) => ReactNode);
  overviewActions?: ReactNode;
  initialTabId?: string;
  /** A shared layout for the extra tabs: their order, hidden ones, and ones shown inside the Overview instead of as a tab. */
  tabLayout?: { id: string; place: "tab" | "overview"; hidden: boolean }[];
  dialogClassName?: string;
  templateType?: string;
  recordTitle?: string;
  headerContent?: ReactNode;
  footerContent?: ReactNode;
  rowPosition?: number;
  rowCount?: number;
  onPreviousRow?: () => void;
  onNextRow?: () => void;
}) {
  const appearance = useDialogAppearance();
  // Master Template > Customize > Pop-up tabs reaches every record pop-up on a Master-linked page, for the tabs it has.
  const linkedLook = useLinkedMasterLook();
  const tabLayout = ownTabLayout ?? linkedLook?.popupTabs;
  const inventoryTabsId = useId();
  // Template-created pages share the same record chrome, including custom template IDs.
  const sharedTemplateChrome = Boolean(templateType) || productStyle;
  const compactDialog = sharedTemplateChrome || collectionStyle;
  // Ads record pop-ups open in the Task Template's box: wide, full height, light scrim, the same short pop-in.
  const taskBox = templateType === "ads" && compactDialog && !embedded;
  const rowDialog = useResizableDialog(appearance !== "inventory", `tdo.custom-page.${tabTitle}.${productStyle ? "products" : "collection"}.dialogSize.${taskBox ? "task.v1" : "v1"}`);
  const normalizedTabs = useMemo(() => {
    if (!collectionStyle) return tabs.map(tab => ({ ...tab, contents: tabContents(tab) }));
    const savedOverviewTools = tabs.find(tab => tab.id === "builtin-overview-tools");
    const savedWork = tabs.find(tab => tab.id === "builtin-work");
    const savedTabs = tabs
      .map(tab => ({ ...tab, contents: tabContents(tab) }))
      .filter(tab => templateType === "ads" ? !["builtin-overview-tools", "builtin-work", "builtin-tags"].includes(tab.id) : !/analytics/i.test(tab.id) && !/analytics/i.test(tab.label) && !/^fdfdf$/i.test(tab.label.trim()) && !["builtin-overview-tools", "builtin-work", "builtin-notes", "builtin-tags"].includes(tab.id))
      .map((tab, index) => ({ ...tab, order: 10 + index }));
    return [
      { id: "builtin-overview-tools", label: "Overview tools", visible: false, order: 0, layout: savedOverviewTools?.layout || "balanced", contents: savedOverviewTools ? tabContents(savedOverviewTools) : [] },
      ...(!productStyle && showCollectionTags ? [{ id: "builtin-tags", label: builtinTagsLabel, visible: appearance === "inventory" ? tabs.find(tab => tab.id === "builtin-tags")?.visible !== false : true, order: 1, contents: [{ ...createContent("tags", "Tags"), id: "builtin-tags", order: 0, width: 1600, height: 650 }] }] : []),
      ...(appearance === "inventory" && !extraTabs.some(tab => tab.id === "builtin-work" || (templateType === "ads" && tab.id === "reachouts")) ? [{ id: "builtin-work", label: "Work", visible: savedWork?.visible !== false, order: 0.5, contents: savedWork ? tabContents(savedWork) : [{ ...createContent("task", "Work"), id: "builtin-work-task", order: 0, width: 1600, height: 650 }] }] : []),
      ...savedTabs,
    ] as RowModalTabCustomization[];
  }, [appearance, builtinTagsLabel, collectionStyle, productStyle, showCollectionTags, tabs, extraTabs, templateType]);
  const visibleTabs = useMemo(() => normalizedTabs.filter(tab => tab.visible).sort((a, b) => a.order - b.order), [normalizedTabs]);
  const sourceRow = rowNumber(row);
  const [active, setActive] = useState(initialTabId);
  const [tabsOpen, setTabsOpen] = useState(false);
  const [overviewCustomizeOpen, setOverviewCustomizeOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [fieldOpen, setFieldOpen] = useState(false);
  const [selectedFields, setSelectedFields] = useState<string[]>([]);
  const [customFieldName, setCustomFieldName] = useState("");
  const [toolOpen, setToolOpen] = useState(false);
  const [draftLabel, setDraftLabel] = useState("");
  const [draftTool, setDraftTool] = useState<RowModalContentCustomization>(() => createContent("text"));
  const [draftToolKinds, setDraftToolKinds] = useState<RowModalTabKind[]>([]);
  const [values, setValues] = useState<Record<string, ContentValue>>({});
  const [accountUsers, setAccountUsers] = useState<DirectoryUser[]>([]);
  const [loadingValues, setLoadingValues] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const storedContentSaveQueue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => { if (!error) return; const timer = window.setTimeout(() => setError(""), 5000); return () => window.clearTimeout(timer); }, [error]);
  const [draggedToolId, setDraggedToolId] = useState<string | null>(null);
  const [liveSizes, setLiveSizes] = useState<Record<string, { width: number; height: number }>>({});
  const tabsMenuRef = useRef<HTMLDivElement>(null);
  const overviewCustomizeRef = useRef<HTMLDivElement>(null);
  const activeTab = active === "overview" ? normalizedTabs.find(tab => tab.id === "builtin-overview-tools") : visibleTabs.find(tab => tab.id === active);
  const activeExtraTab = extraTabs.find(tab => tab.id === active);
  // The shared layout: tabs it lists come in its order (others keep theirs, after); a hidden one leaves the bar; an "overview" one is a block under the Overview.
  const layoutOf = (tab: { id: string; label: string }) => masterPopupTabFor(tabLayout, tab.id, tab.label);
  const orderedExtraTabs = tabLayout?.length ? [...extraTabs].sort((a, b) => (layoutOf(a)?.index ?? Number.MAX_SAFE_INTEGER) - (layoutOf(b)?.index ?? Number.MAX_SAFE_INTEGER)) : extraTabs;
  const barExtraTabs = orderedExtraTabs.filter(tab => { const item = layoutOf(tab); return !item || (!item.hidden && (item.place !== "overview" || !showOverview)); });
  const overviewExtraTabs = showOverview ? orderedExtraTabs.filter(tab => { const item = layoutOf(tab); return Boolean(item && !item.hidden && item.place === "overview"); }) : [];
  /** Opening a tab from the Overview: one that sits inside the Overview is scrolled to instead. */
  const openTab = (id: string) => {
    if (!overviewExtraTabs.some(tab => tab.id === id)) { setActive(id); return; }
    setActive("overview");
    window.requestAnimationFrame(() => document.querySelector(`[data-overview-block="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };
  const applyRecordTabColor = (button: HTMLButtonElement | null, selected: boolean) => {
    if (!uniformBlueTabs || !button) return;
    button.style.setProperty("background", selected ? "#1683cf" : "transparent", "important");
    button.style.setProperty("background-image", "none", "important");
    button.style.setProperty("color", selected ? "#fff" : "rgb(var(--text2))", "important");
    button.style.setProperty("border-color", selected ? "#1683cf" : "transparent", "important");
    button.querySelectorAll<HTMLElement | SVGElement>("span, svg").forEach(child => {
      child.style.setProperty("color", "inherit", "important");
      child.style.setProperty("background-color", "transparent", "important");
    });
  };
  const activeContents = activeTab?.contents || [];
  const canArrangeActiveTab = Boolean(canConfigure && activeTab && (active === "overview" || active === "builtin-notes" || !collectionStyle || !activeTab.id.startsWith("builtin-")));
  const isProductsTemplate = templateType === "products" || productStyle;
  const allowKpiCards = !isProductsTemplate && (["collection", "smart", "custom"].includes(templateType || "") || (collectionStyle && !productStyle));
  const nonKpiPattern = /date|time|created|updated|due|since|year|month|day|url|link|domain|id\b|sku|style|code|phone|zip|postal|#|order_number/i;
  const numericHeaders = useMemo(() => {
    if (!allowKpiCards) return [];
    return headers.filter(header => {
      if (nonKpiPattern.test(header.trim())) return false;
      return rows.some(item => {
        const val = String(item[header] || "").trim();
        if (!val || /^(https?:\/\/|www\.)/i.test(val) || /^\d{4}-\d{2}-\d{2}/.test(val)) return false;
        return Number.isFinite(parseChartNumber(val));
      });
    });
  }, [allowKpiCards, headers, rows]);
  const availableOverviewColumns = overviewAvailableColumns || headers;
  const resolvedOverviewColumns = overviewColumns === undefined ? availableOverviewColumns : overviewColumns.filter(header => availableOverviewColumns.includes(header));
  const resolvedKpiColumns = !allowKpiCards ? [] : kpiColumns === undefined ? numericHeaders.slice(0, 5) : kpiColumns.filter(header => numericHeaders.includes(header));

  useEffect(() => { setActive(initialTabId); }, [initialTabId, row._row_id]);

  useEffect(() => {
    if (!tabsOpen) return;
    const closeOutside = (event: PointerEvent) => { if (!tabsMenuRef.current?.contains(event.target as Node)) setTabsOpen(false); };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [tabsOpen]);
  useEffect(() => {
    if (!overviewCustomizeOpen) return;
    const closeOutside = (event: PointerEvent) => { if (!overviewCustomizeRef.current?.contains(event.target as Node)) setOverviewCustomizeOpen(false); };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [overviewCustomizeOpen]);
  useEffect(() => { if (openAddToolOnMount && canConfigure) setToolOpen(true); }, [canConfigure, openAddToolOnMount]);
  useEffect(() => { if (openAddTabOnMount && canConfigure) setAddOpen(true); }, [canConfigure, openAddTabOnMount]);
  useEffect(() => { if (!showOverview && active === "overview" && visibleTabs.length) setActive(visibleTabs[0].id); }, [active, showOverview, visibleTabs]);
  useEffect(() => {
    if (!normalizedTabs.some(tab => tab.contents.some(content => content.kind === "task"))) return;
    let cancelled = false;
    taskApi.meta().then(meta => { if (!cancelled) setAccountUsers(meta.assignees || []); }).catch(() => { if (!cancelled) setAccountUsers([]); });
    return () => { cancelled = true; };
  }, [normalizedTabs]);

  useEffect(() => {
    let cancelled = false;
    if (!sourceRow && !loadContent) { setLoadingValues(false); return; }
    setLoadingValues(true);
    (loadContent ? loadContent() : api.shippingCostControl.getRowContent(tabTitle, sourceRow)).then(response => {
      if (cancelled) return;
      const loaded = Object.fromEntries(Object.entries(response.items).map(([id, item]) => [id, item.value || {}]));
      setValues(loaded);
    }).catch(() => { if (!cancelled) setError("This content is temporarily unavailable. Please try again."); }).finally(() => { if (!cancelled) setLoadingValues(false); });
    return () => { cancelled = true; };
  }, [loadContent, sourceRow, tabTitle]);

  useEffect(() => {
    setLiveSizes(current => {
      let changed = false;
      const next = { ...current };
      activeContents.forEach(content => {
        const fieldValue = content.kind === "field" ? String(values[content.id]?.value ?? row[content.source_column] ?? "") : "";
        const isImageField = content.kind === "field" && /^(https?:\/\/|www\.)/i.test(fieldValue) && (/image|photo|thumbnail|picture/i.test(content.source_column) || /\.(png|jpe?g|gif|webp|avif|svg)(?:[?#].*)?$/i.test(fieldValue));
        if (collectionStyle && isImageField) {
          const existing = next[content.id];
          if (!existing || [40, 48, 72, 120, 135, 138, 145, 150, 220, 240, 260, 420].includes(existing.height)) {
            next[content.id] = { width: 190, height: 270 };
            changed = true;
          }
          return;
        }
        if (collectionStyle && content.kind === "field" && (!content.height || [40, 48, 72, 135, 138, 145, 150, 220, 240, 260, 420].includes(content.height))) {
          if (!next[content.id]) {
            next[content.id] = { width: content.width || 320, height: 104 };
            changed = true;
          }
          return;
        }
        if (content.kind !== "attachment" || content.height) return;
        const hasMedia = Array.isArray(values[content.id]?.links) && values[content.id].links.length > 0;
        const desired = { width: 420, height: hasMedia ? 620 : 210 };
        const existing = next[content.id];
        if (!existing || (existing.width === 420 && [210, 620].includes(existing.height) && existing.height !== desired.height)) {
          next[content.id] = desired; changed = true;
        }
      });
      return changed ? next : current;
    });
  }, [activeContents, collectionStyle, row, values]);

  const updateTabs = async (next: RowModalTabCustomization[]) => { setSaving(true); setError(""); try { await onTabsChange(next); return true; } catch { setError("We couldn't save the tab changes. Please try again."); return false; } finally { setSaving(false); } };
  const addTab = async () => {
    if (!draftLabel.trim()) return;
    const nextTab: RowModalTabCustomization = { id: `custom-${Date.now()}`, label: draftLabel.trim(), visible: true, order: normalizedTabs.length + 1, layout: "balanced", contents: [] };
    if (!await updateTabs([...normalizedTabs, nextTab])) return;
    setActive(nextTab.id); setAddOpen(false); setDraftLabel("");
  };
  const addConnectedFields = async () => {
    if (!activeTab || !selectedFields.length) return;
    const additions = selectedFields.filter(column => !activeTab.contents.some(content => content.kind === "field" && content.source_column === column)).map((column, index) => ({ ...createContent("field", column), source_column: column, label: column, order: activeTab.contents.length + index, ...(collectionStyle ? { width: 320, height: 104 } : {}) }));
    if (!additions.length) return;
    const next = normalizedTabs.map(tab => tab.id === activeTab.id ? { ...tab, contents: [...tab.contents, ...additions] } : tab);
    if (!await updateTabs(next)) return;
    setSelectedFields([]); setFieldOpen(false);
  };
  const createConnectedField = async () => {
    const name = customFieldName.trim();
    if (!activeTab || !name) return;
    setSaving(true); setError("");
    try {
      await onAddColumn(name, "text", []);
      const field = { ...createContent("field", name), source_column: name, label: name, order: activeTab.contents.length, ...(collectionStyle ? { width: 320, height: 104 } : {}) };
      const next = normalizedTabs.map(tab => tab.id === activeTab.id ? { ...tab, contents: [...tab.contents, field] } : tab);
      await onTabsChange(next);
      setValues(current => ({ ...current, [field.id]: { value: "" } }));
      setCustomFieldName(""); setFieldOpen(false);
    } catch { setError("We couldn't create that connected field. Please try again."); }
    finally { setSaving(false); }
  };
  const addTool = async () => {
    if (!activeTab || !draftToolKinds.length) return;
    const tools = draftToolKinds.map(kind => ({
      ...createContent(kind),
      ...(collectionStyle ? nativeCollectionToolSize(kind) : {}),
      label: draftToolKinds.length === 1 && draftTool.label.trim() ? draftTool.label.trim() : choiceFor(kind).label,
    }));
    const next = normalizedTabs.map(tab => tab.id === activeTab.id ? { ...tab, contents: [...tools, ...tab.contents].map((content, order) => ({ ...content, order })) } : tab);
    if (!await updateTabs(next)) return;
    setToolOpen(false); setDraftTool(createContent("text")); setDraftToolKinds([]);
  };
  const applyTabLayout = async (layout: RowModalTabLayout) => {
    if (!activeTab) return;
    const sized = activeTab.contents.map((content, index) => {
      const dimensions = layout === "compact" ? { width: 260, height: content.kind === "field" ? 135 : 180 }
        : layout === "studio" ? { width: 1100, height: content.kind === "field" ? 150 : 260 }
          : layout === "spotlight" ? (index === 0 ? { width: 760, height: 420 } : { width: 330, height: 220 })
            : layout === "grid" ? { width: 300, height: 240 }
              : { width: 430, height: content.kind === "field" ? 150 : 260 };
      return { ...content, ...dimensions };
    });
    setLiveSizes(current => {
      const next = { ...current };
      sized.forEach(content => { next[content.id] = { width: content.width || 300, height: content.height || 220 }; });
      return next;
    });
    await updateTabs(normalizedTabs.map(tab => tab.id === activeTab.id ? { ...tab, layout, contents: sized } : tab));
  };
  const removeTool = async (contentId: string) => {
    if (!activeTab) return;
    const remaining = activeTab.contents.filter(content => content.id !== contentId).map((content, order) => ({ ...content, order }));
    await updateTabs(normalizedTabs.map(tab => tab.id === activeTab.id ? { ...tab, contents: remaining } : tab));
  };
  const removeActiveTab = async () => {
    if (!activeTab || !window.confirm(`Remove the "${activeTab.label}" tab and its tools?`)) return;
    setActive("overview");
    await updateTabs(normalizedTabs.filter(tab => tab.id !== activeTab.id));
  };
  const moveTool = async (targetId: string) => {
    if (!activeTab || !draggedToolId || draggedToolId === targetId) return;
    const reordered = [...activeTab.contents];
    const from = reordered.findIndex(content => content.id === draggedToolId);
    const to = reordered.findIndex(content => content.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved);
    setDraggedToolId(null);
    await updateTabs(normalizedTabs.map(tab => tab.id === activeTab.id ? { ...tab, contents: reordered.map((content, order) => ({ ...content, order })) } : tab));
  };
  const startToolResize = (event: ReactPointerEvent<HTMLButtonElement>, content: RowModalContentCustomization) => {
    event.preventDefault(); event.stopPropagation();
    const card = event.currentTarget.closest<HTMLElement>("[data-tool-card]");
    if (!card || !activeTab) return;
    const rect = card.getBoundingClientRect();
    const startX = event.clientX; const startY = event.clientY;
    let finalWidth = rect.width; let finalHeight = rect.height;
    const move = (pointer: PointerEvent) => {
      const minimumWidth = content.kind === "field" ? 150 : 190;
      finalWidth = Math.max(minimumWidth, Math.min(1500, rect.width + pointer.clientX - startX));
      const minimumHeight = content.kind === "field" ? 92 : 140;
      finalHeight = Math.max(minimumHeight, Math.min(1000, rect.height + pointer.clientY - startY));
      setLiveSizes(current => ({ ...current, [content.id]: { width: finalWidth, height: finalHeight } }));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", stop);
      const next = normalizedTabs.map(tab => tab.id === activeTab.id ? { ...tab, contents: tab.contents.map(item => item.id === content.id ? { ...item, width: Math.round(finalWidth), height: Math.round(finalHeight) } : item) } : tab);
      void updateTabs(next);
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", stop, { once: true });
  };
  const saveContent = async () => {
    const savable = activeContents.filter(content => content.kind !== "details" && !(content.kind === "field" && readOnlyHeaders.includes(content.source_column)));
    if (!savable.length || (!sourceRow && !saveStoredContent)) return;
    setSaving(true); setSaved(false); setError("");
    try {
      await Promise.all(savable.map(content => content.kind === "field" && content.source_column
        ? onSaveField(content.source_column, String(values[content.id]?.value ?? row[content.source_column] ?? ""))
        : saveStoredContent
          ? saveStoredContent(content, values[content.id] || {})
          : api.shippingCostControl.saveRowContent({ tab: tabTitle, row: sourceRow, content_id: content.id, content_kind: content.kind, value: values[content.id] || {} })));
      setSaved(true); window.setTimeout(() => setSaved(false), 5000);
    }
    catch { setError("We couldn't save this content. Please try again."); }
    finally { setSaving(false); }
  };
  const isTextTitle = (value: unknown) => {
    const text = String(value ?? "").trim();
    return Boolean(text && !/^https?:\/\//i.test(text) && !/^[-+]?\d+(?:\.\d+)?$/.test(text));
  };
  const titleHeader = headers.find(header => /(^|\s)(name|title|collection|product|order|tracking)(\s|$)/i.test(header) && isTextTitle(row[header]));
  const title = recordTitle?.trim() || (titleHeader ? String(row[titleHeader]).trim() : `${contextLabel} details`);
  const subtitleHeader = headers.find(header => /handle|slug/i.test(header) && isTextTitle(row[header]));
  const imageHeader = headers.find(header => { const value = String(row[header] || "").trim(); return /^(https?:\/\/|www\.)/i.test(value) && (/image|photo|thumbnail|picture/i.test(header) || /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i.test(value)); });
  const imageValue = imageHeader ? safeUrl(String(row[imageHeader] || "")) : "";

  const modal = <div data-record-modal={uniformBlueTabs ? "blue" : undefined} className={`${taskBox ? "oh-dm-overlay" : ""} ${appearance === "inventory" ? "inventory-modal inventory-record-modal" : ""} ${embedded ? "" : "theme-overlay z-[10040]"} flex items-center justify-center ${embedded ? "relative h-full min-h-[34rem] w-full !items-stretch bg-transparent" : (taskBox ? "bg-black/40 backdrop-blur-[2px]" : "bg-slate-900/45 backdrop-blur-lg backdrop-saturate-150 dark:bg-slate-950/65")} ${embedded ? "" : compactDialog ? (taskBox ? "fixed inset-y-0 p-4" : "fixed inset-y-0 p-4 sm:p-6") : "fixed inset-0 p-1.5 sm:p-2.5"}`} style={!embedded && compactDialog ? { left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" } : undefined} onMouseDown={onClose}><div ref={compactDialog ? rowDialog.ref : undefined} role="dialog" aria-modal="true" className={`${taskBox ? "oh-dm-panel" : ""} ${dialogClassName} relative flex max-w-none flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-dark-border dark:bg-dark-bg2 ${embedded ? "w-full shadow-sm" : "shadow-2xl"} ${embedded ? "" : compactDialog ? `min-h-0 min-w-0 max-h-full ${rowDialog.resizing ? "" : "transition-[width,height] duration-150 ease-out"}` : "h-[calc(100vh-20px)] w-full"}`} style={!embedded && compactDialog ? (taskBox && !rowDialog.customized ? { width: "min(1480px, 100%)", height: "100%", maxWidth: "100%", maxHeight: "100%", animation: "tm-pop 0.16s ease-out" } : { width: rowDialog.size.w, height: rowDialog.size.h, maxWidth: "100%", maxHeight: "100%" }) : undefined} onMouseDown={event => event.stopPropagation()}>
    {compactDialog && !embedded && RESIZE_HANDLES.map(handle => <div key={handle.dir} onPointerDown={event => rowDialog.start(event, handle.dir)} className={`absolute z-30 ${handle.className}`} aria-hidden />)}
    <style>{`[data-work-tab="true"] > div:last-child, [data-work-tab="true"] [data-tool-kind="task"] { height:100% !important; min-height:0; } [data-tool-kind="field"] > div.absolute.z-10 { top:auto !important; bottom:.5rem; transform:none !important; } [data-tool-kind="field"] > button.absolute { right:4.75rem !important; bottom:.65rem !important; } [data-tool-kind="field"]:has([data-image-only="true"]) > div.absolute.z-10 { top:.5rem !important; right:.5rem !important; bottom:auto !important; transform:none !important; } [data-tool-kind="field"]:has([data-image-only="true"]) > button.absolute { display:none; } [data-content-kind="analytics"] > [data-tool-body] { display:flex; flex-direction:column; } [data-content-kind="analytics"] > [data-tool-body] > div:last-child { flex:1; height:auto; min-height:8rem; } [data-content-kind="notes"] > [data-tool-body] { display:flex; min-height:0; } [data-content-kind="notes"] > [data-tool-body] > textarea { width:100%; height:100%; min-height:0; resize:none; } [data-content-kind="task"] > [data-tool-body] { display:flex; min-height:0; flex-direction:column; overflow:hidden; } [data-content-kind="task"] > [data-tool-body] > div:first-child { min-height:0; flex:1; overflow:auto; } [data-content-kind="task"] > [data-tool-body] > div:last-child { flex-shrink:0; } [data-content-kind="tags"] > [data-tool-body] { height:100%; min-height:0; overflow:auto; } [data-content-kind="field"] > [data-tool-body], [data-content-kind="text"] > [data-tool-body], [data-content-kind="number"] > [data-tool-body], [data-content-kind="url"] > [data-tool-body], [data-content-kind="status"] > [data-tool-body], [data-content-kind="metric"] > [data-tool-body] { width:100%; min-height:0; } [data-tool-kind="attachment"] [data-content-kind="attachment"] > [data-tool-body] > div.space-y-3 > div { display:block; } [data-tool-kind="attachment"] [data-content-kind="attachment"] > [data-tool-body] > div.space-y-3 > div > div:first-child { height:min(18rem,calc(100% - 1rem)); min-height:7rem; aspect-ratio:auto !important; margin-bottom:.75rem; } [data-tool-kind="attachment"] [data-content-kind="attachment"] > [data-tool-body] > div.space-y-3 > div > button:last-child { margin-top:.5rem; } [data-content-kind="attachment"] input:disabled[value^="/api/panel-media/"] { display:none; }`}</style>
    <style>{`[data-notes-tab="true"] [data-tool-kind="notes"] > div.absolute.z-10 { display:none; }`}</style>
    <style>{`[role="dialog"] > header > div:last-child > [aria-label="Reset modal size"] { order:2; } [role="dialog"] > header > div:last-child > [aria-label="Close modal"] { order:3; }`}</style>
    {appearance !== "inventory" && <style>{`[role="dialog"] > nav > div > button.bg-indigo-600:nth-child(1) { background:#7c3aed !important; } [role="dialog"] > nav > div > button.bg-indigo-600:nth-child(2) { background:#059669 !important; } [role="dialog"] > nav > div > button.bg-indigo-600:nth-child(3) { background:#d97706 !important; } [role="dialog"] > nav > div > button.bg-indigo-600:nth-child(4) { background:#0d9488 !important; } [role="dialog"] > nav > div > button.bg-indigo-600:nth-child(n+5) { background:#0284c7 !important; }`}</style>}
    <style>{`[data-content-kind="notes"] > [data-tool-body] { flex-direction:column; overflow:hidden; } [data-content-kind="notes"] > [data-tool-body] > div:first-child { min-height:0; flex:1; overflow:auto; } [data-content-kind="notes"] > [data-tool-body] > div:last-child { flex-shrink:0; }`}</style>
    <ProductPopupHeader title={title} context={contextLabel} kind={<span className="tm-pillbtn"><Database size={13} />{productStyle ? "Product" : contextLabel}</span>} subtitle={!productStyle && subtitleHeader ? String(row[subtitleHeader] || "") : undefined} image={imageValue ? <RecordHeaderImage key={imageValue} src={imageValue} title={title} /> : undefined}
      navigation={<>{rowPosition && rowCount ? <div className="flex shrink-0 items-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-dark-border dark:bg-dark-bg"><button type="button" onClick={onPreviousRow} disabled={!onPreviousRow} title="Previous row" aria-label="Previous row" className="grid h-8 w-8 place-items-center text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 disabled:pointer-events-none disabled:opacity-30 dark:text-dark-text2 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"><ChevronLeft size={16} /></button><span className="border-x border-slate-200 px-2.5 text-[11px] font-semibold tabular-nums text-slate-500 dark:border-dark-border dark:text-dark-text3">{rowPosition} / {rowCount}</span><button type="button" onClick={onNextRow} disabled={!onNextRow} title="Next row" aria-label="Next row" className="grid h-8 w-8 place-items-center text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 disabled:pointer-events-none disabled:opacity-30 dark:text-dark-text2 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"><ChevronRight size={16} /></button></div> : null}</>}
      actions={<>
        {canConfigure && <button type="button" className="tm-btn ghost" onClick={() => setAddOpen(true)}><Plus size={13} />Add block</button>}
        {activeTab && canConfigure && !collectionStyle && <><button type="button" onClick={() => setFieldOpen(true)} className="btn-secondary h-10"><TableProperties size={14} />Add field</button>{showAddTool && <button type="button" onClick={() => setToolOpen(true)} className="btn-primary h-10"><Plus size={14} />Add tool</button>}</>}{collectionStyle && canConfigure && (active === "overview" || appearance === "inventory") && showAddTool && <button type="button" onClick={() => { if (appearance === "inventory" && !canArrangeActiveTab) setActive("overview"); setToolOpen(true); }} className={appearance === "inventory" ? "btn-secondary h-10" : "inline-flex h-10 items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-700 shadow-sm hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"}><Plus size={13} />Add tool</button>}{canConfigure && (active === "overview" || appearance === "inventory") && onOverviewColumnsChange && <div ref={overviewCustomizeRef} className="relative"><button type="button" onClick={() => { if (appearance === "inventory") setActive("overview"); setOverviewCustomizeOpen(value => !value); }} className={`group inline-flex h-10 items-center gap-2 rounded-xl border px-3.5 text-xs font-bold shadow-sm transition-all ${overviewCustomizeOpen ? "border-indigo-500 bg-indigo-600 text-white shadow-indigo-500/20" : "border-indigo-200 bg-gradient-to-r from-indigo-50 to-violet-50 text-indigo-700 hover:border-indigo-300 hover:shadow-md dark:border-indigo-500/30 dark:from-indigo-500/15 dark:to-violet-500/10 dark:text-indigo-200"}`}><span className={`grid h-6 w-6 place-items-center rounded-lg ${overviewCustomizeOpen ? "bg-white/15" : "bg-white shadow-sm dark:bg-indigo-500/15"}`}><SlidersHorizontal size={13} /></span><span>Info cards</span><ChevronDown size={13} className={`transition-transform ${overviewCustomizeOpen ? "rotate-180" : "group-hover:translate-y-0.5"}`} /></button>{overviewCustomizeOpen && <div className={`absolute right-0 top-full z-30 mt-2 gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-2xl dark:border-dark-border dark:bg-dark-bg2 ${allowKpiCards && numericHeaders.length ? "grid w-[min(88vw,460px)] sm:grid-cols-2" : "w-64"}`}><section><div className="mb-2 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Info cards</div><div className="max-h-64 space-y-1 overflow-y-auto pr-1">{availableOverviewColumns.map(header => <label key={header} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-slate-50 dark:hover:bg-dark-bg3"><input type="checkbox" checked={resolvedOverviewColumns.includes(header)} onChange={() => void onOverviewColumnsChange(resolvedOverviewColumns.includes(header) ? resolvedOverviewColumns.filter(item => item !== header) : [...resolvedOverviewColumns, header])} /><span className="truncate">{header}</span></label>)}</div></section>{allowKpiCards && numericHeaders.length > 0 && <section><div className="mb-2 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">KPI cards</div><div className="max-h-64 space-y-1 overflow-y-auto pr-1">{numericHeaders.map(header => <label key={header} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-slate-50 dark:hover:bg-dark-bg3"><input type="checkbox" checked={resolvedKpiColumns.includes(header)} onChange={() => void onKpiColumnsChange?.(resolvedKpiColumns.includes(header) ? resolvedKpiColumns.filter(item => item !== header) : [...resolvedKpiColumns, header])} /><span className="truncate">{header}</span></label>)}</div></section>}</div>}</div>}{canConfigure && (!collectionStyle || productStyle || appearance === "inventory") && <div ref={tabsMenuRef} className="relative"><button type="button" onClick={() => setTabsOpen(value => !value)} className="btn-secondary h-10"><SlidersHorizontal size={13} />Tabs</button>{tabsOpen && <div className="absolute right-0 top-full z-20 mt-2 w-64 rounded-lg border border-slate-200 bg-white p-3 shadow-2xl dark:border-dark-border dark:bg-dark-bg2"><div className="mb-2 flex items-center justify-between"><span className="text-[10px] font-bold uppercase text-slate-500 dark:text-dark-text3">Manage tabs</span><button type="button" onClick={() => { setAddOpen(true); setTabsOpen(false); }} className="text-[10px] font-bold text-indigo-600 dark:text-indigo-300"><Plus size={11} className="inline" /> Add</button></div><div className="max-h-64 space-y-1 overflow-y-auto">{normalizedTabs.filter(tab => appearance !== "inventory" || tab.id !== "builtin-overview-tools").map(tab => <div key={tab.id} className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-slate-50 dark:hover:bg-dark-bg3"><label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-[11px]"><input type="checkbox" checked={tab.visible} onChange={async event => { const visible = event.target.checked; if (await updateTabs(normalizedTabs.map(item => item.id === tab.id ? { ...item, visible } : item)) && !visible) setActive(current => current === tab.id ? "overview" : current); }} /><span className="truncate">{tab.label}</span></label>{(appearance !== "inventory" || !tab.id.startsWith("builtin-")) && <button type="button" title="Remove tab" onClick={() => { if (active === tab.id) setActive("overview"); void updateTabs(normalizedTabs.filter(item => item.id !== tab.id)); }} className="rounded p-1 text-slate-500 hover:text-red-500 dark:text-dark-text3 dark:hover:text-red-400"><Trash2 size={12} /></button>}</div>)}</div></div>}</div>}{compactDialog && !embedded && <button type="button" onClick={rowDialog.reset} title="Reset modal size" aria-label="Reset modal size" className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-950 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"><RotateCcw size={16} /></button>}
        {headerContent}
        <button type="button" onClick={onClose} aria-label="Close modal" className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-950 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"><X size={17} /></button>
      </>} />
    {!hideTabBar && (sharedTemplateChrome ? <ProductPopupTabs wrap={templateType === "products_dashboard"} idPrefix={inventoryTabsId} panelId={`${inventoryTabsId}-panel`} active={active} onChange={setActive} tabs={[
      ...(showOverview ? [{ id: "overview", label: "Overview" }] : []),
      ...barExtraTabs.map(tab => ({ id: tab.id, label: tab.label, icon: tab.icon, badge: tab.badge })),
      ...visibleTabs.map(tab => ({ id: tab.id, label: tab.label, badge: !collectionStyle && !productStyle ? tab.contents.length : undefined })),
    ]} ariaLabel="Record sections">
      {canConfigure && <button type="button" aria-label="Add tab" onClick={() => setAddOpen(true)}><Plus size={13} />Add tab</button>}
    </ProductPopupTabs> : appearance === "inventory" ? <nav data-record-tabs={uniformBlueTabs ? "blue" : undefined} className="inventory-record-tabs" aria-label="Inventory record navigation">
      <div className="inventory-record-tab-group">
      <OpsTabs id={inventoryTabsId} panelId={`${inventoryTabsId}-panel`} label="Inventory record sections" active={active} onChange={setActive}
        tabs={[...(showOverview ? [{ key: "overview", label: "Info" }] : []), ...barExtraTabs.map(tab => ({ key: tab.id, label: tab.label })), ...visibleTabs.map(tab => ({ key: tab.id, label: tab.label }))]} />
      {canConfigure && <button type="button" className="inventory-record-add-tab" onClick={() => setAddOpen(true)}><Plus size={13} aria-hidden="true" />Add tab</button>}
      </div>
    </nav> : <nav data-record-tabs={uniformBlueTabs ? "blue" : undefined} className={`${templateType === "ads" ? "tm-e" : ""} flex shrink-0 items-center overflow-x-auto border-b border-slate-200 px-5 py-3 dark:border-dark-border [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`}><div className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-1 dark:border-dark-border dark:bg-dark-bg [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">{showOverview && <button type="button" ref={button => applyRecordTabColor(button, active === "overview")} aria-selected={active === "overview"} onClick={() => setActive("overview")} className={`shrink-0 whitespace-nowrap rounded-md px-3 py-2 text-xs font-bold transition-colors ${active === "overview" ? "bg-indigo-600 text-white shadow-sm" : "text-slate-500 hover:bg-white hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"}`}>Info</button>}{barExtraTabs.map(tab => <button key={tab.id} type="button" ref={button => applyRecordTabColor(button, active === tab.id)} aria-selected={active === tab.id} onClick={() => setActive(tab.id)} className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-2 text-xs font-bold transition-colors ${active === tab.id ? extraTabAccent === "indigo" ? "bg-indigo-600 text-white shadow-sm" : "bg-teal-600 text-white shadow-sm" : "text-slate-500 hover:bg-white hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"}`}>{tab.icon && <span className="shrink-0">{tab.icon}</span>}<span>{tab.label}</span>{tab.badge && <span className="ml-1 shrink-0">{tab.badge}</span>}</button>)}{visibleTabs.map(tab => <button key={tab.id} type="button" ref={button => applyRecordTabColor(button, active === tab.id)} aria-selected={active === tab.id} onClick={() => setActive(tab.id)} className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-2 text-xs font-bold transition-colors ${active === tab.id ? "bg-indigo-600 text-white shadow-sm" : "text-slate-500 hover:bg-white hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"}`}><span>{tab.label}</span>{!collectionStyle && <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[9px] ${active === tab.id ? "bg-white/20 text-white" : "bg-slate-200 text-slate-500 dark:bg-dark-bg3 dark:text-dark-text3"}`}>{tab.contents.length}</span>}</button>)}{canConfigure && <button type="button" title="Add tab" onClick={() => setAddOpen(true)} className="ml-1 inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-dashed border-indigo-400/60 px-3 text-[11px] font-bold text-indigo-600 transition-colors hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-500/10"><Plus size={13} /><span>Add tab</span></button>}</div></nav>)}
    {error && <div role="alert" className="mx-5 mt-4 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-400">{error}</div>}
    {saved && <div role="status" className="mx-5 mt-4 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">Content saved.</div>}
    <main id={sharedTemplateChrome || appearance === "inventory" ? `${inventoryTabsId}-panel` : undefined} role={sharedTemplateChrome || appearance === "inventory" ? "tabpanel" : undefined} aria-labelledby={sharedTemplateChrome || appearance === "inventory" ? `${inventoryTabsId}-${active}` : undefined} className={`min-h-0 flex-1 bg-white p-5 dark:bg-dark-bg/35 ${active === "builtin-work" && !activeExtraTab ? "overflow-hidden" : directInfoEditing && active === "overview" ? "overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" : "overflow-y-auto"}`}>
      {activeExtraTab && (typeof activeExtraTab.content === "function" ? activeExtraTab.content(setActive) : activeExtraTab.content)}
      {showOverview && (active === "overview" || keepOverviewMounted) && <div hidden={active !== "overview"} className="space-y-4">
        {allowKpiCards && resolvedKpiColumns.length > 0 && <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">{resolvedKpiColumns.map(header => { const value = String(row[header] || ""); const parsed = parseChartNumber(value); const tone = Number.isFinite(parsed) && parsed < 0 ? "border-red-400 bg-red-50 dark:bg-red-500/10" : Number.isFinite(parsed) && parsed > 0 ? "border-emerald-400 bg-emerald-50 dark:bg-emerald-500/10" : "border-slate-300 bg-slate-50 dark:border-dark-border dark:bg-dark-bg3"; return <article key={header} className={`min-w-0 rounded-xl border px-4 py-3 shadow-2xs ${tone}`}><div className="truncate text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">{header}</div><div className={`mt-2 truncate text-xl font-bold tabular-nums ${Number.isFinite(parsed) && parsed < 0 ? "text-red-600 dark:text-red-300" : Number.isFinite(parsed) && parsed > 0 ? "text-emerald-700 dark:text-emerald-300" : "text-slate-950 dark:text-dark-text"}`}>{value || "—"}</div></article>; })}</div>}
        {(overviewContent ? (typeof overviewContent === "function" ? overviewContent(openTab, { headers: resolvedOverviewColumns, availableHeaders: availableOverviewColumns, sizes: overviewFieldSizes, positions: overviewFieldPositions, canConfigure, setHeaders: onOverviewColumnsChange, setSizes: onOverviewFieldSizesChange, setPositions: onOverviewFieldPositionsChange }) : overviewContent) : collectionStyle ? <CollectionStyleRowOverview contextLabel={contextLabel} headers={resolvedOverviewColumns} kpiHeaders={[]} row={row} rows={rows} canEdit={canEdit} canConfigure={canConfigure} readOnlyHeaders={readOnlyHeaders} onSaveField={onSaveField} directFieldEditing={directInfoEditing} infoCardSizes={overviewFieldSizes} onInfoCardSizesChange={onOverviewFieldSizesChange} onHeadersChange={onOverviewColumnsChange} /> : <CustomerStyleRowOverview contextLabel={contextLabel} headers={resolvedOverviewColumns} row={row} rows={rows} canEdit={canEdit} canConfigure={canConfigure} readOnlyHeaders={readOnlyHeaders} onSaveField={onSaveField} infoCardSizes={overviewFieldSizes} onInfoCardSizesChange={onOverviewFieldSizesChange} onHeadersChange={onOverviewColumnsChange} />)}
        {overviewActions}
        {overviewExtraTabs.map(tab => <section key={tab.id} data-overview-block={tab.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
          <h3 className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-900 dark:border-dark-border dark:text-dark-text"><ProductTabIcon label={tab.label} icon={tab.icon} />{tab.label}{tab.badge}</h3>
          <div className="min-w-0 p-4">{typeof tab.content === "function" ? tab.content(openTab) : tab.content}</div>
        </section>)}
      </div>}
      {activeTab && <div data-work-tab={active === "builtin-work" ? "true" : undefined} data-notes-tab={active === "builtin-notes" ? "true" : undefined} className={active === "builtin-work" || active === "builtin-notes" ? "h-full min-h-0" : "space-y-4"}>
        {canArrangeActiveTab && active !== "overview" && active !== "builtin-notes" && <div className="grid items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 dark:border-dark-border dark:bg-dark-bg2/70 lg:grid-cols-[minmax(180px,1fr)_auto_minmax(180px,1fr)]"><div className="flex min-w-0 items-center gap-2"><span className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[10px] font-bold uppercase tracking-wide text-slate-700 shadow-sm dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2"><LayoutGrid size={12} className="shrink-0 text-indigo-500" /><span className="truncate">{activeTab.label}</span></span><span className="shrink-0 rounded-full border border-slate-200 bg-white px-2 py-1 text-[9px] font-bold text-slate-500 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3">{activeContents.length} item{activeContents.length === 1 ? "" : "s"}</span></div><div className="flex flex-wrap items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white p-1 shadow-sm dark:border-dark-border dark:bg-dark-bg">{tabLayouts.map(preset => { const Icon = preset.icon; const selected = (activeTab.layout || "balanced") === preset.id; return <button key={preset.id} type="button" title={preset.label} onClick={() => void applyTabLayout(preset.id)} className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[9px] font-bold transition-colors ${selected ? "bg-slate-900 text-white shadow-sm dark:bg-slate-100 dark:text-slate-900" : "text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"}`}><Icon size={11} />{preset.label}</button>; })}</div><div className="flex items-center justify-end gap-2"><button type="button" onClick={() => setFieldOpen(true)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-[10px] font-bold text-slate-700 shadow-sm hover:bg-slate-100 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2 dark:hover:bg-dark-bg"><TableProperties size={12} />Add field</button>{showAddTool && <button type="button" onClick={() => setToolOpen(true)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 text-[10px] font-bold text-emerald-700 shadow-sm hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/15"><Plus size={12} />Add tool</button>}<button type="button" title="Remove tab" onClick={() => void removeActiveTab()} className="grid h-9 w-9 place-items-center rounded-lg border border-slate-200 bg-white text-slate-400 hover:border-red-300 hover:bg-red-50 hover:text-red-500 dark:border-dark-border dark:bg-dark-bg3 dark:hover:border-red-500/30 dark:hover:bg-red-500/10"><Trash2 size={13} /></button></div></div>}
        {active !== "overview" && !loadingValues && !activeContents.length && <div className="flex min-h-52 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center dark:border-dark-border dark:bg-dark-bg2/60"><span className="flex h-11 w-11 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-600 dark:border-indigo-500/25 dark:bg-indigo-500/15 dark:text-indigo-300"><TableProperties size={20} /></span><h4 className="mt-3 text-xs font-bold text-slate-900 dark:text-dark-text">This tab is empty</h4><p className="mt-1 max-w-md text-[10px] leading-5 text-slate-500 dark:text-dark-text3">Add a connected field or an independent tool to build this workspace.</p>{canConfigure && !collectionStyle && <div className="mt-4 flex gap-2"><button type="button" onClick={() => setFieldOpen(true)} className="btn-secondary"><TableProperties size={13} />Add field</button>{showAddTool && <button type="button" onClick={() => setToolOpen(true)} className="btn-primary"><Plus size={13} />Add tool</button>}</div>}</div>}
        {loadingValues ? <WorkspaceRecordSkeleton name="record details" /> : <div className={`flex flex-wrap items-start gap-x-3 gap-y-1 ${active === "builtin-notes" ? "h-full min-h-0" : ""}`}>{activeContents.map(content => { const defaults = defaultToolSize(content.kind); const storedSize = liveSizes[content.id] || { width: content.width || defaults.width, height: content.height || defaults.height }; const hasLegacyCompactSize = !liveSizes[content.id] && (!content.width || !content.height || (content.width === defaults.width && content.height === defaults.height)); const isNativeCollectionTool = collectionStyle && ["tags", "analytics", "notes", "task"].includes(content.kind) && hasLegacyCompactSize; const size = collectionStyle && content.kind === "field" && !liveSizes[content.id] && (!content.height || [72, 135, 145, 150].includes(content.height)) ? { width: content.width || 500, height: 40 } : isNativeCollectionTool ? nativeCollectionToolSize(content.kind) : storedSize; const autoSizeNotes = active === "builtin-notes" && content.kind === "notes"; const noteCount = Array.isArray(values[content.id]?.notes) ? values[content.id].notes.length : 0; const toolHeight = autoSizeNotes ? `min(${190 + noteCount * 64}px, 100%)` : `${size.height}px`; return <div key={content.id} data-tool-card data-tool-kind={content.kind} onDragOver={event => { if (canArrangeActiveTab) event.preventDefault(); }} onDrop={() => { if (canArrangeActiveTab) void moveTool(content.id); }} style={{ width: `min(100%, ${size.width}px)`, height: toolHeight }} className={`group relative min-w-0 max-w-full shrink-0 rounded-xl transition-all ${content.kind === "task" || autoSizeNotes ? "overflow-hidden" : "overflow-auto"} ${draggedToolId === content.id ? "scale-[0.99] opacity-45" : "opacity-100"}`}>{canArrangeActiveTab && <><div className={`absolute z-10 flex items-center gap-1 transition-opacity ${content.kind === "task" ? "right-44 top-4" : "right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"}`}><button type="button" draggable onDragStart={event => { event.dataTransfer.effectAllowed = "move"; setDraggedToolId(content.id); }} onDragEnd={() => setDraggedToolId(null)} title="Drag to reorder" className="cursor-grab rounded-lg border border-dark-border bg-dark-bg2 p-1.5 text-dark-text3 shadow hover:border-indigo-500/30 hover:text-indigo-400 active:cursor-grabbing"><GripVertical size={14} /></button><button type="button" title="Remove tool" onClick={() => void removeTool(content.id)} className="rounded-lg border border-dark-border bg-dark-bg2 p-1.5 text-dark-text3 shadow hover:border-red-500/30 hover:bg-red-500/10 hover:text-red-400"><Trash2 size={13} /></button></div><button type="button" onPointerDown={event => startToolResize(event, content)} title="Drag to resize tool" className={`absolute bottom-1 right-1 z-20 cursor-nwse-resize rounded-md bg-dark-bg2/90 p-1 text-dark-text3 shadow hover:text-indigo-400 ${content.kind === "field" ? "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" : ""}`}><Maximize2 size={13} /></button></>}<ContentEditor content={content} row={row} rows={rows} value={values[content.id] || {}} colorRules={columnColorRules[content.source_column]} accountUsers={accountUsers} canEdit={canEdit && !(content.kind === "field" && readOnlyHeaders.includes(content.source_column))} backendWorkKey={`${tabTitle}:${String(row._row_id || sourceRow)}`} contextLabel={contextLabel} collectionStyle={collectionStyle} loadTagCatalog={loadTagCatalog} saveTagCatalog={saveTagCatalog} onChange={value => { setValues(current => ({ ...current, [content.id]: value })); if (collectionStyle && saveStoredContent) { const persist = () => saveStoredContent(content, value); storedContentSaveQueue.current = storedContentSaveQueue.current.then(persist, persist).catch(() => setError("We couldn't save this content. Please try again.")); } }} /></div>; })}</div>}
      </div>}
    </main>
    <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 bg-white px-5 py-4 dark:border-dark-border dark:bg-dark-bg2">{footerContent || <><button type="button" onClick={onClose} className="btn-secondary">Close</button>{activeContents.some(content => content.kind !== "details" && content.kind !== "tags") && canEdit && <button type="button" disabled={saving || (!sourceRow && !saveStoredContent)} onClick={() => void saveContent()} className="btn-primary">{saving ? <SkBlock width={13} height={13} /> : <Save size={13} />}{saving ? "Saving..." : "Save all changes"}</button>}</>}</footer>
  </div>
    {addOpen && <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md" onMouseDown={() => setAddOpen(false)}>
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-indigo-500/25 dark:bg-dark-bg2 dark:shadow-black/60" onMouseDown={event => event.stopPropagation()}>
        <div className="relative overflow-hidden border-b border-slate-200 bg-gradient-to-br from-indigo-50 via-white to-violet-50 px-6 py-5 dark:border-dark-border dark:from-indigo-500/15 dark:via-dark-bg2 dark:to-violet-500/10"><div className="pr-12"><div className="text-[10px] font-bold uppercase tracking-[0.18em] text-indigo-600 dark:text-indigo-400">Row workspace</div><h3 className="mt-1 text-xs font-bold text-slate-900 dark:text-dark-text">Add a new tab</h3><p className="mt-1 text-[11px] leading-5 text-slate-500 dark:text-dark-text3">Create a focused area for fields, tasks, tags, or notes. You can arrange everything after creation.</p></div><button type="button" onClick={() => setAddOpen(false)} className="absolute right-4 top-4 grid h-8 w-8 place-items-center rounded-lg border border-slate-200 bg-white text-slate-500 shadow-sm hover:border-red-200 hover:text-red-500 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:border-red-500/30 dark:hover:text-red-400" aria-label="Close"><X size={15} /></button></div>
        <div className="space-y-4 p-6"><label className="block"><span className="mb-2 block text-[10px] font-bold uppercase tracking-wide text-dark-text3">Tab name</span><input autoFocus maxLength={50} value={draftLabel} onChange={event => setDraftLabel(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && draftLabel.trim()) void addTab(); }} className="input-field h-11 w-full text-xs" placeholder="e.g. Follow-up, Review, Research" /></label><div className="grid grid-cols-3 gap-2">{["Follow-up", "Review", "Notes"].map(suggestion => <button key={suggestion} type="button" onClick={() => setDraftLabel(suggestion)} className="rounded-lg border border-dark-border bg-dark-bg px-3 py-2 text-[10px] font-semibold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:bg-indigo-500/10 hover:text-indigo-300">{suggestion}</button>)}</div><div className="rounded-lg border border-dark-border bg-dark-bg/60 px-3 py-2.5 text-[10px] leading-4 text-dark-text3">The new tab starts empty. Add fields or independent tools from its toolbar.</div></div>
        <div className="flex items-center justify-between border-t border-slate-200 px-6 py-4 dark:border-dark-border"><span className="text-[10px] text-slate-500 dark:text-dark-text3">{draftLabel.trim().length}/50 characters</span><div className="flex gap-2"><button type="button" onClick={() => setAddOpen(false)} className="btn-secondary">Cancel</button><button type="button" disabled={saving || !draftLabel.trim()} onClick={() => void addTab()} className="btn-primary"><ListPlus size={13} />{saving ? "Creating..." : "Create tab"}</button></div></div>
      </div>
    </div>}
    {fieldOpen && activeTab && <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md" onMouseDown={() => setFieldOpen(false)}>
      <div className="flex max-h-[calc(100vh-32px)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-dark-border dark:bg-dark-bg2" onMouseDown={event => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-dark-border"><div><div className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">{activeTab.label}</div><h3 className="mt-1 text-xs font-bold text-slate-900 dark:text-dark-text">Add a connected field</h3><p className="mt-1 text-xs text-slate-500 dark:text-dark-text3">The selected column will always show the cell belonging to the open row.</p></div><button type="button" onClick={() => setFieldOpen(false)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-red-500 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-red-400"><X size={17} /></button></div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg"><div className="mb-3 flex items-start justify-between gap-3"><div><h4 className="text-xs font-bold text-slate-900 dark:text-dark-text">Existing fields</h4><p className="mt-1 text-[10px] text-slate-500 dark:text-dark-text3">Click fields to select them, then add everything in one step.</p></div>{selectedFields.length > 0 && <span className="rounded-full bg-emerald-50 px-2 py-1 text-[9px] font-bold text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">{selectedFields.length} selected</span>}</div><div className="grid max-h-64 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">{headers.filter(header => !activeTab.contents.some(content => content.kind === "field" && content.source_column === header)).map(header => { const selected = selectedFields.includes(header); return <button key={header} type="button" onClick={() => setSelectedFields(current => selected ? current.filter(item => item !== header) : [...current, header])} className={`flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs transition-colors ${selected ? "border-emerald-400 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200" : "border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text2 dark:hover:bg-dark-bg3"}`}><span className={`grid h-5 w-5 shrink-0 place-items-center rounded-md ${selected ? "bg-emerald-500 text-white" : "border border-slate-300 bg-white text-slate-400 dark:border-dark-border dark:bg-dark-bg3"}`}>{selected ? <Check size={11} /> : <Plus size={11} />}</span><span className="truncate font-semibold">{header}</span></button>; })}</div>{headers.every(header => activeTab.contents.some(content => content.kind === "field" && content.source_column === header)) && <div className="rounded-lg border border-dashed border-slate-200 p-5 text-center text-xs text-slate-400 dark:border-dark-border">All available fields are already on this tab.</div>}<button type="button" disabled={!selectedFields.length || saving} onClick={() => void addConnectedFields()} className="mt-3 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-400 bg-emerald-500 px-3 text-xs font-bold text-white hover:bg-emerald-600 disabled:opacity-40"><Plus size={13} />Add {selectedFields.length || "selected"} field{selectedFields.length === 1 ? "" : "s"}</button></section>
          {canEdit && <section className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 dark:border-dark-border dark:bg-dark-bg/50"><div className="mb-3 flex items-center gap-2"><span className="grid h-7 w-7 place-items-center rounded-lg bg-slate-200 text-slate-600 dark:bg-dark-bg3 dark:text-dark-text2"><Plus size={13} /></span><div><h4 className="text-xs font-bold text-slate-900 dark:text-dark-text">New field</h4><p className="text-[10px] text-slate-500 dark:text-dark-text3">Enter a name and it will be added to this workspace and tab.</p></div></div><div className="flex gap-2"><input value={customFieldName} onChange={event => setCustomFieldName(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && customFieldName.trim()) void createConnectedField(); }} className="input-field h-10 min-w-0 flex-1" placeholder="Field name" /><button type="button" disabled={!customFieldName.trim() || saving} onClick={() => void createConnectedField()} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700 shadow-sm hover:bg-slate-100 disabled:opacity-40 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2 dark:hover:bg-dark-bg">{saving ? <SkBlock width={13} height={13} /> : <Plus size={13} />}{saving ? "Adding" : "Add field"}</button></div></section>}
        </div>
      </div>
    </div>}
    {toolOpen && activeTab && <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-md" onMouseDown={() => setToolOpen(false)}>
      <div className="flex max-h-[calc(100vh-32px)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-dark-border dark:bg-dark-bg2" onMouseDown={event => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-dark-border"><div><div className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">{activeTab.label}</div><h3 className="mt-1 text-xs font-bold text-slate-900 dark:text-dark-text">Add tools</h3><p className="mt-1 text-xs text-slate-500 dark:text-dark-text3">Select one or multiple tools. They will be added side by side at the start of this tab.</p></div><button type="button" onClick={() => setToolOpen(false)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-red-500 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-red-400"><X size={17} /></button></div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          <label className="block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-dark-text3">Tools</span><ModalMultiPicker values={draftToolKinds} onChange={selected => { const kinds = selected as RowModalTabKind[]; setDraftToolKinds(kinds); if (kinds.length === 1) setDraftTool(createContent(kinds[0])); }} placeholder="Choose Task, Tags, or Notes…" options={choices.filter(choice => selectableToolKinds.has(choice.kind) && (["notes", "tags"].includes(choice.kind) || !activeTab.contents.some(content => content.kind === choice.kind))).map(choice => ({ value: choice.kind, label: choice.label, description: choice.description }))} /><span className="mt-1 block text-[9px] text-dark-text3">Notes and Tags can be added multiple times. Other tools can be added once per tab.</span></label>
          {draftToolKinds.length === 1 && <label className="block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-dark-text3">Tool title (optional)</span><input autoFocus value={draftTool.label} onChange={event => setDraftTool(current => ({ ...current, label: event.target.value }))} placeholder={choiceFor(draftToolKinds[0]).label} className="input-field h-9 w-full" /></label>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-4 dark:border-dark-border"><button type="button" onClick={() => setToolOpen(false)} className="btn-secondary">Cancel</button><button type="button" disabled={saving || !draftToolKinds.length} onClick={() => void addTool()} className="btn-primary"><Plus size={13} />{saving ? "Adding..." : `Add ${draftToolKinds.length || ""} tool${draftToolKinds.length === 1 ? "" : "s"}`}</button></div>
      </div>
    </div>}
  </div>;
  return embedded ? modal : <PageOverlay>{modal}</PageOverlay>;
}
