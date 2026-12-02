/* ============================================================
   Shared designer-pipeline logic & monday.com-style pills.
   Single source of truth for status/priority/progress so the
   Overview and PipelineView never drift apart.
   ============================================================ */
import React, { useEffect, useLayoutEffect, useRef, useState, useCallback, ComponentType, ReactNode } from "react";
import { createPortal } from "react-dom";
import { User, CalendarDays, Check, CircleAlert, ChevronLeft, ChevronRight, ClipboardList, Image as ImageIcon, Plus, Play, Video, Link2, X, ExternalLink } from "lucide-react";
import { cleanTaskPriorityText } from "../../lib/taskTrackerText";

/* ============================================================
   Popover — rendered into <body> so it is never clipped by a
   scrolling/overflow-hidden ancestor, and never trapped by a
   backdrop-blur ancestor (which breaks position:fixed).
   ============================================================ */
export function Popover({
  anchor,
  onClose,
  width = 176,
  align = "center",
  zIndex = 90,
  children,
}: {
  anchor: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  width?: number;
  align?: "center" | "left";
  zIndex?: number;
  children: React.ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      if (!a) return;
      const h = boxRef.current?.offsetHeight ?? 0;
      const gap = 6;
      const boundaryNode = anchor.current?.closest("[data-popover-boundary]");
      const boundaryRect = boundaryNode ? (boundaryNode as HTMLElement).getBoundingClientRect() : null;
      const maxW = boundaryRect ? boundaryRect.width : window.innerWidth;
      const sidePad = 8;
      const panelW = Math.max(110, Math.min(width, Math.max(110, maxW - sidePad * 2)));

      let left = align === "left" ? a.left : a.left + a.width / 2 - panelW / 2;
      if (boundaryRect) {
        left = Math.max(
          boundaryRect.left + sidePad,
          Math.min(left, boundaryRect.right - panelW - sidePad),
        );
      } else {
        left = Math.max(sidePad, Math.min(left, window.innerWidth - panelW - sidePad));
      }

      const preferredTop = a.bottom + gap;
      const altTop = a.top - gap - h;
      const topCandidates = boundaryRect
        ? [preferredTop, altTop].map((candidate) =>
            Math.max(
              boundaryRect.top + sidePad,
              Math.min(candidate, boundaryRect.bottom - h - sidePad),
            ),
          )
        : [Math.max(sidePad, Math.min(preferredTop, window.innerHeight - h - sidePad)), Math.max(sidePad, Math.min(altTop, window.innerHeight - h - sidePad))];

      const enoughBelow = boundaryRect
        ? a.bottom + gap + h <= boundaryRect.bottom - sidePad
        : a.bottom + gap + h <= window.innerHeight - sidePad;
      const top = enoughBelow ? topCandidates[0] : topCandidates[1];
      setPos({ top, left, width: panelW });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [anchor, width, align, children]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const panelZ = zIndex + 1;

  return createPortal(
    <>
      <div className="fixed inset-0" style={{ zIndex: zIndex }} onClick={onClose} />
      <div
        ref={boxRef}
        style={{ position: "fixed", top: pos?.top ?? -9999, left: pos?.left ?? -9999, width: pos?.width ?? width, visibility: pos ? "visible" : "hidden", zIndex: panelZ }}
        className="rounded-xl border border-dark-border2 bg-dark-bg2 shadow-2xl overflow-hidden animate-expand-down"
      >
        {children}
      </div>
    </>,
    document.body,
  );
}

/* ---- Item shape (mirrors getDesignerPipelineItems in driveApi) ---- */
export interface PipelineItem {
  id: number;
  image_url: string;
  image_label: string;
  current_stage_order: number;
  status: string; // backend pipeline status: 'in_progress' | 'completed'
  stages_status?: { stage_order: number; stage_name: string; stage_type: string; status: string }[];
  sheet_row_id?: number | null;
  created_at: string;
  updated_at?: string | null;
  priority?: string | null;
  progress?: number | null;
  manual_status?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  due_date?: string | null;
  assigned_user?: string | null;
  note?: string | null;
  employee_note?: string | null;
  prompt?: string | null;
  model_image_url?: string | null;
  dress_image_url?: string | null;
  background_image_url?: string | null;
  raw_image_url?: string | null;
  final_image_url?: string | null;
  final_video_url?: string | null;
  content_type?: string | null;
  scene?: string | null;
  lighting?: string | null;
  quality?: string | null;
  /* Remaining "Prompt system" shot-setup columns, synced per sheet row. */
  time_of_day?: string | null;
  camera?: string | null;
  style?: string | null;
  movement?: string | null;
  model_pose?: string | null;
  /* Outputs: "4 sec video" column (final_video_url = "Final 8-10 sec video"). */
  video_url?: string | null;
  project_id?: string | null;
  phase_id?: string | null;
  /* JSON array of {id, text, done} — the popup's subtask checklist. Kept as the
     raw string the API stores so a parse failure is handled where it is read,
     not silently swallowed by the type. */
  subtasks?: string | null;
  /* JSON {source, images, videos} — full per-task asset lists persisted
     server-side so the whole team sees the same uploads (not per-browser
     localStorage). Kept as a raw string; parse defensively where read. */
  task_assets?: string | null;
  /* JSON {kind_index: {m1, m2, status}} — approval state shared across users. */
  task_approvals?: string | null;
  source_asset_urls?: string | null;
  source_work_order_id?: number | null;
  board_list?: string | null;
}

export interface PipelineSubtask {
  id: string;
  text: string;
  done: boolean;
}

/** Parse the stored blob defensively — a bad value must not blank the popup. */
export function parseSubtasks(raw?: string | null): PipelineSubtask[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && (typeof item.text === "string" || typeof item.title === "string"))
      .map((item, index) => ({
        id: String(item.id ?? `s-${index}`),
        text: String(item.text ?? item.title),
        done: Boolean(item.done),
      }));
  } catch {
    return [];
  }
}

export function normalizeImageUrl(url?: string | null): string {
  if (!url) return "";
  let u = url.trim();
  if (!u) return "";

  const markdownUrl = u.match(/\((https?:\/\/[^)\s]+)\)/i)?.[1];
  const plainUrl = u.match(/https?:\/\/[^\s)\]]+/i)?.[0];
  if (markdownUrl || plainUrl) {
    u = markdownUrl || plainUrl || u;
  }

  // Prepend https:// if protocol is missing but domain is recognizable
  if (!/^https?:\/\//i.test(u)) {
    if (
      u.includes("drive.google.com") ||
      u.includes("dropbox.com") ||
      u.includes("googleusercontent.com") ||
      u.includes("drive.usercontent.google.com")
    ) {
      u = "https://" + u;
    }
  }

  if (u.includes("dropbox.com")) {
    if (u.includes("dl=0")) {
      u = u.replace("dl=0", "raw=1");
    } else if (!u.includes("raw=1") && !u.includes("dl=1")) {
      u = u.includes("?") ? `${u}&raw=1` : `${u}?raw=1`;
    }
    return u;
  }

  if (u.includes("drive.google.com") || u.includes("drive.usercontent.google.com") || u.includes("googleusercontent.com")) {
    if (u.includes("/drive/folders/")) return u;
    const fileIdMatch = u.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || u.match(/[?&]id=([a-zA-Z0-9_-]+)/) || u.match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (fileIdMatch && fileIdMatch[1]) {
      return `https://drive.google.com/thumbnail?id=${fileIdMatch[1]}&sz=w1000`;
    }
  }

  return u;
}

/* ---- Attach auth token to same-origin asset URLs ---- */
export function withToken(url: string): string {
  if (!url) return "";
  if (/^(data:|blob:)/i.test(url.trim())) return url;
  const normalized = normalizeImageUrl(url);
  if (/[?&]token=/i.test(normalized)) return normalized;
  const token = localStorage.getItem("tdo_token") || "";
  if (!token) return normalized;

  if (/^https?:\/\//i.test(normalized)) {
    try {
      const target = new URL(normalized);
      if (target.origin !== window.location.origin) return normalized;
      target.searchParams.set("token", token);
      return target.toString();
    } catch {
      return normalized;
    }
  }

  return `${normalized}${normalized.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
}

/* ---- A link that still works outside this tab ----
 *
 * `withToken()` is right for an `<img src>`: the browser resolves `/api/...`
 * against the page it is on. It is wrong for anything a person copies or opens
 * in a new tab, because a relative path pasted into an address bar has no
 * origin to resolve against — the browser reads `api/v1/drive/thumbnail/…` as a
 * *hostname* and tries `http://api/…`, which resolves nowhere. That is the
 * broken link, and it is why only some assets failed: the ones stored as real
 * Drive links were never rewritten, so they opened.
 *
 * So a shared link is, in order of preference:
 *   1. the file's own Drive page — no token, no expiry, opens for anyone with
 *      access to the file, which is what somebody pasting a link into chat
 *      actually wants;
 *   2. failing that, an absolute same-origin URL carrying the token, which at
 *      least opens for the person who copied it while their session lasts;
 *   3. otherwise the link exactly as stored.
 */
export function shareableAssetUrl(url: string): string {
  const trimmed = (url || "").trim();
  if (!trimmed) return "";

  /* Our own proxy path carries the Drive id too, and an asset stored that way
     is exactly the case that was breaking — so it is read back out rather than
     handed on as an internal path. */
  const internal = trimmed.match(/\/api\/v1\/drive\/(?:thumbnail|file)\/([a-zA-Z0-9_-]+)/);
  const driveId = googleDriveFileId(trimmed) || (internal ? internal[1] : "");
  if (driveId) return `https://drive.google.com/file/d/${driveId}/view`;

  const href = toHref(trimmed);
  if (href.startsWith("/")) {
    try {
      return new URL(withToken(href), window.location.origin).toString();
    } catch {
      return `${window.location.origin}${withToken(href)}`;
    }
  }
  return href;
}

export function SafeImage({
  src,
  alt = "",
  className = "",
  iconClassName = "w-4 h-4 text-dark-text3",
}: {
  src?: string | null;
  alt?: string;
  className?: string;
  iconClassName?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const fullSrc = src ? withToken(src) : "";

  if (!fullSrc || failed) {
    return (
      <div className={`w-full h-full flex items-center justify-center bg-dark-bg3/60 ${className}`}>
        <ImageIcon className={iconClassName} />
      </div>
    );
  }

  return (
    <img
      src={fullSrc}
      alt={alt}
      className={className}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

/* ============================================================
   Status (monday-style, settable)
   ============================================================ */
export const COMPLETION_PENDING_STATUS = "Done (Pending Approval)" as const;
export const COMPLETION_PENDING_STATUS_PREFIX = `${COMPLETION_PENDING_STATUS}@`;
export const statusPendingApproval = (previousProgress: number): string =>
  `${COMPLETION_PENDING_STATUS_PREFIX}${Math.max(0, Math.min(100, Math.round(previousProgress)))}`;
export const COMPLETION_REJECTED_STATUS = "Redo" as const;
export const COMPLETION_REJECTED_STATUS_PREFIX = `${COMPLETION_REJECTED_STATUS}@`;
export const LEGACY_COMPLETION_REJECTED_STATUS = "In Review Rejected" as const;
export const LEGACY_COMPLETION_REJECTED_STATUS_PREFIX = `${LEGACY_COMPLETION_REJECTED_STATUS}@`;
export const statusReviewRejected = (previousProgress: number): string =>
  `${COMPLETION_REJECTED_STATUS_PREFIX}${Math.max(0, Math.min(100, Math.round(previousProgress)))}`;
export const parseCompletionPendingProgress = (manualStatus?: string | null): number | null => {
  if (!manualStatus?.startsWith(COMPLETION_PENDING_STATUS_PREFIX)) return null;
  const raw = manualStatus.slice(COMPLETION_PENDING_STATUS_PREFIX.length);
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) return null;
  return parsed;
};
export const parseCompletionRejectedProgress = (manualStatus?: string | null): number | null => {
  const prefix = manualStatus?.startsWith(COMPLETION_REJECTED_STATUS_PREFIX)
    ? COMPLETION_REJECTED_STATUS_PREFIX
    : manualStatus?.startsWith(LEGACY_COMPLETION_REJECTED_STATUS_PREFIX)
      ? LEGACY_COMPLETION_REJECTED_STATUS_PREFIX
      : null;
  if (!manualStatus || !prefix) return null;
  const raw = manualStatus.slice(prefix.length);
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) return null;
  return parsed;
};

export type StatusLevel =
  | "Working on it"
  | "Done"
  | "Stuck"
  | "Open"
  | "Not Started"
  | typeof COMPLETION_PENDING_STATUS
  | typeof COMPLETION_REJECTED_STATUS;

export const STATUS_LEVELS: readonly StatusLevel[] = [
  "Open",
  "Working on it",
  "Done",
  "Stuck",
  COMPLETION_PENDING_STATUS,
  COMPLETION_REJECTED_STATUS,
];

/* Status options offered in the dropdowns. "In Review" (both the pending and
   rejected completion statuses) is a read-only state the backend drives when a
   "Done" request comes in for approval — it is never something a user picks, so
   it is kept out of every dropdown on both the employee and admin side. */
export const STATUS_OPTIONS: readonly StatusLevel[] = STATUS_LEVELS.filter(
  (s) => s !== COMPLETION_PENDING_STATUS && s !== COMPLETION_REJECTED_STATUS,
);

/** Exact monday.com (Vibe design system) label colors.
    Applied as INLINE styles, not Tailwind classes, so index.css light-mode
    overrides can never repaint them — identical in dark and light. */
export type PillStyle = { bg: string; fg: string };

export const STATUS_CONFIG: Record<StatusLevel, PillStyle> = {
  "Working on it": { bg: "#fdab3d", fg: "#ffffff" },
  Done: { bg: "#00c875", fg: "#ffffff" },
  Stuck: { bg: "#e2445c", fg: "#ffffff" },
  Open: { bg: "#dbeafe", fg: "#2563eb" },
  "Not Started": { bg: "#dbeafe", fg: "#2563eb" },
  [COMPLETION_PENDING_STATUS]: { bg: "#f97316", fg: "#ffffff" },
  [COMPLETION_REJECTED_STATUS]: { bg: "#ef4444", fg: "#ffffff" },
};

/** Auto status derived from the real pipeline state. */
export function getDerivedStatus(item: Pick<PipelineItem, "status" | "stages_status">): StatusLevel {
  if (item.status === "completed") return "Done";
  if (item.stages_status?.some((s) => s.status === "rejected")) return "Stuck";
  return "Working on it";
}

/** Effective status: a manual override wins over the pipeline-derived default. */
export function getEffectiveStatus(item: PipelineItem): StatusLevel {
  const m = item.manual_status;
  if (m && m.startsWith(COMPLETION_PENDING_STATUS)) return COMPLETION_PENDING_STATUS;
  if (m && m.startsWith(COMPLETION_REJECTED_STATUS_PREFIX)) return COMPLETION_REJECTED_STATUS;
  if (m && m.startsWith(LEGACY_COMPLETION_REJECTED_STATUS_PREFIX)) return COMPLETION_REJECTED_STATUS;
  if (m === "Not Started") return "Open";
  if (m && (STATUS_LEVELS as readonly string[]).includes(m)) return m as StatusLevel;
  return getDerivedStatus(item);
}

/* ============================================================
   Priority (monday-style, settable)
   ============================================================ */
export type PriorityLevel = "Urgent" | "High" | "Medium" | "Low";

export const PRIORITY_LEVELS: readonly PriorityLevel[] = ["Urgent", "High", "Medium", "Low"];

export const PRIORITY_CONFIG: Record<PriorityLevel, PillStyle> = {
  Urgent: { bg: "#990000", fg: "#ffffff" },
  High: { bg: "#a25ddc", fg: "#ffffff" },
  Medium: { bg: "#579bfc", fg: "#ffffff" },
  Low: { bg: "#78bef8", fg: "#1f2937" },
};

/** monday's date-label colors: green when on track, red when overdue. */
export const DATE_OK = "#00c875";
export const DATE_LATE = "#e2445c";

export function getPriority(item: PipelineItem): PriorityLevel {
  return cleanTaskPriorityText(item.priority, "Medium");
}

/* ============================================================
   Progress
   ============================================================ */
export function getAutoProgress(
  item: Pick<PipelineItem, "status" | "stages_status">,
  stagesCount: number,
): number {
  if (item.status === "completed") return 100;
  if (!stagesCount) return 0;
  const done = item.stages_status?.filter((s) => s.status === "completed").length || 0;
  return Math.round((done / stagesCount) * 100);
}

/** Effective progress: a manual override (0-100) wins over auto-from-stages. */
export function getEffectiveProgress(item: PipelineItem, stagesCount: number): number {
  return typeof item.progress === "number" ? item.progress : getAutoProgress(item, stagesCount);
}

/* ============================================================
   useDebouncedCallback — coalesce rapid slider drags into one save
   ============================================================ */
export function useDebouncedCallback<A extends unknown[]>(
  fn: (...args: A) => void,
  delay: number,
): (...args: A) => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return useCallback(
    (...args: A) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => fnRef.current(...args), delay);
    },
    [delay],
  );
}

/* ============================================================
   Settable pill (generic) + Status / Priority wrappers
   Click to open a monday-style label menu; closes on outside click.
   ============================================================ */
interface PillProps<T extends string> {
  value: T;
  options: readonly T[];
  config: Record<T, PillStyle>;
  onChange: (v: T) => void;
  format?: (v: T) => React.ReactNode;
  className?: string;
  /** monday table look: the colour fills the whole cell (no rounding, no gap). */
  fill?: boolean;
  /** Standard sheet look: compact tinted badge instead of a solid block. */
  soft?: boolean;
  /** Align the popover under the dropdown button. */
  align?: "center" | "left";
  /** Popover panel width in px. */
  width?: number;
  /** Popover stacking context. */
  zIndex?: number;
}

function SettablePill<T extends string>({
  value,
  options,
  config,
  onChange,
  format,
  className = "",
  fill = false,
  soft = false,
  align = "center",
  width = 160,
  zIndex = 130,
}: PillProps<T>) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const cfg = config[value] || (options.length ? config[options[0]] : null) || { bg: "#fdab3d", fg: "#ffffff" };
  const label = (v: T) => (format ? format(v) : v);

  return (
    <div className={`w-full flex items-center justify-center ${className}`}>
      <button
        ref={btnRef}
        onClick={() => setOpen((o) => !o)}
        style={
          soft
            ? { background: `${cfg.bg}1f`, color: cfg.bg, borderColor: `${cfg.bg}59` }
            : { background: cfg.bg, color: cfg.fg }
        }
        className={
          soft
            ? "w-[92%] py-1 px-2 rounded-full border text-[11px] font-bold tracking-wide transition-opacity duration-150 hover:opacity-80 cursor-pointer flex items-center justify-center text-center truncate"
            : "w-[92%] py-1.5 px-2 rounded-lg text-xs font-bold tracking-wide transition-all duration-150 hover:brightness-110 hover:scale-[1.02] active:scale-[0.98] cursor-pointer shadow-xs flex items-center justify-center text-center truncate"
        }
      >
        {label(value)}
      </button>
      {open && (
        <Popover anchor={btnRef} onClose={() => setOpen(false)} width={width} align={align} zIndex={zIndex}>
          <div className="p-1.5 space-y-1 bg-white/95 dark:bg-dark-bg2/95 backdrop-blur-xl rounded-2xl border border-slate-200/80 dark:border-white/10 shadow-2xl shadow-black/30 animate-expand-down [animation-fill-mode:both]">
            {options.map((opt) => {
              const c = config[opt] || { bg: "#fdab3d", fg: "#ffffff" };
              return (
                <button
                  key={opt}
                  onClick={() => {
                    onChange(opt);
                    setOpen(false);
                  }}
                  style={{ background: c.bg, color: c.fg }}
                  className={`w-full px-3 py-1.5 rounded-xl text-xs font-bold text-center transition-all duration-150 hover:brightness-110 hover:scale-[1.02] active:scale-[0.98] cursor-pointer ${
                    opt === value ? "ring-2 ring-white/60 shadow-lg" : "opacity-90 hover:opacity-100"
                  }`}
                >
                  {label(opt)}
                </button>
              );
            })}
          </div>
        </Popover>
      )}
    </div>
  );
}

export function StatusPill({
  status,
  onChange,
  options,
  format,
  className,
  fill,
  soft,
  align,
  width,
  zIndex,
}: {
  status: StatusLevel;
  onChange: (s: StatusLevel) => void;
  options?: readonly StatusLevel[];
  format?: (v: StatusLevel) => React.ReactNode;
  className?: string;
  fill?: boolean;
  soft?: boolean;
  align?: "center" | "left";
  width?: number;
  zIndex?: number;
}) {
  return (
<SettablePill
      value={status}
      options={options || STATUS_OPTIONS}
      config={STATUS_CONFIG}
      onChange={onChange}
      format={format}
      className={className}
      fill={fill}
      soft={soft}
      align={align}
      width={width}
      zIndex={zIndex}
    />
  );
}

export function PriorityPill({
  priority,
  onChange,
  className,
  fill,
  soft,
  align,
  width,
  zIndex,
}: {
  priority: PriorityLevel;
  onChange: (p: PriorityLevel) => void;
  className?: string;
  fill?: boolean;
  soft?: boolean;
  align?: "center" | "left";
  width?: number;
  zIndex?: number;
}) {
  return (
    <SettablePill
      value={priority}
      options={PRIORITY_LEVELS}
      config={PRIORITY_CONFIG}
      onChange={onChange}
      format={(p) => p}
      className={className}
      fill={fill}
      soft={soft}
      align={align}
      width={width}
      zIndex={zIndex}
    />
  );
}

/* ============================================================
   Dates: helpers + Timeline pill (monday-style, settable)
   ============================================================ */
export function parseDate(s?: string | null): Date | null {
  if (!s) return null;
  const d = new Date(`${s}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtShort(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** "Aug 3 – 4" | "Aug 3 – Sep 1" | "Aug 3" | "" */
export function formatRange(start?: string | null, end?: string | null): string {
  const s = parseDate(start);
  const e = parseDate(end);
  if (s && e) return s.getMonth() === e.getMonth() ? `${fmtShort(s)} – ${e.getDate()}` : `${fmtShort(s)} – ${fmtShort(e)}`;
  if (e) return fmtShort(e);
  if (s) return fmtShort(s);
  return "";
}

/** Overdue = end date is before today and the item isn't Done. */
export function isOverdue(end?: string | null, done = false): boolean {
  const e = parseDate(end);
  if (!e || done) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return e.getTime() < today.getTime();
}

/* ============================================================
   CalendarPanel — the month grid that opens on any date field
   (monday-style: click a day, no typing).
   ============================================================ */
function toISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function CalendarPanel({
  start,
  end,
  onSelect,
  onClear,
}: {
  start?: string | null;
  end?: string | null;
  onSelect: (iso: string) => void;
  onClear?: () => void;
}) {
  const anchorDate = parseDate(start) ?? parseDate(end) ?? new Date();
  const [view, setView] = useState(new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1));

  const y = view.getFullYear();
  const m = view.getMonth();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const lead = (new Date(y, m, 1).getDay() + 6) % 7; // Monday-first
  const todayISO = toISO(new Date());

  return (
    <div className="p-2.5 w-full">
      {/* Month nav */}
      <div className="flex items-center justify-between mb-2">
        <button
          onClick={() => setView(new Date(y, m - 1, 1))}
          className="p-1 rounded-md text-dark-text3 hover:text-dark-text hover:bg-dark-bg3 transition-colors"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <span className="text-xs font-bold text-dark-text">{view.toLocaleString("en-US", { month: "long", year: "numeric" })}</span>
        <button
          onClick={() => setView(new Date(y, m + 1, 1))}
          className="p-1 rounded-md text-dark-text3 hover:text-dark-text hover:bg-dark-bg3 transition-colors"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-0.5 mb-1">
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <div key={i} className="text-center text-[9px] font-bold text-dark-text3">
            {d}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-0.5">
        {Array.from({ length: lead }).map((_, i) => (
          <div key={`lead-${i}`} />
        ))}
        {Array.from({ length: daysInMonth }).map((_, i) => {
          const iso = toISO(new Date(y, m, i + 1));
          const isStart = !!start && iso === start;
          const isEnd = !!end && iso === end;
          const inRange = !!start && !!end && iso > start && iso < end;
          const isToday = iso === todayISO;
          return (
            <button
              key={iso}
              onClick={() => onSelect(iso)}
              style={isStart || isEnd ? { background: DATE_OK, color: "#ffffff" } : undefined}
              className={`h-7 rounded-md text-[11px] font-medium transition-colors ${
                isStart || isEnd
                  ? "font-bold"
                  : inRange
                  ? "bg-dark-accent/15 text-dark-text"
                  : isToday
                  ? "text-dark-accent font-bold hover:bg-dark-bg3"
                  : "text-dark-text2 hover:bg-dark-bg3"
              }`}
            >
              {i + 1}
            </button>
          );
        })}
      </div>

      {onClear && (start || end) && (
        <button
          onClick={onClear}
          className="mt-2 w-full text-[10px] font-semibold text-red-400 hover:text-red-300 py-1 rounded-md hover:bg-red-500/10 transition-colors"
        >
          Clear
        </button>
      )}
    </div>
  );
}

export function TimelinePill({
  start,
  end,
  done,
  onChange,
  className = "",
}: {
  start?: string | null;
  end?: string | null;
  done?: boolean;
  onChange: (start: string, end: string) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  const label = formatRange(start, end);
  const overdue = isOverdue(end, done);
  const has = !!label;

  return (
    <div className={className}>
      <button
        ref={btnRef}
        onClick={() => setOpen((o) => !o)}
        style={has ? { background: overdue ? DATE_LATE : DATE_OK, color: "#ffffff" } : undefined}
        className={`w-full py-1.5 px-2 rounded-md text-[10px] font-bold tracking-wide transition-opacity hover:opacity-90 cursor-pointer flex items-center justify-center gap-1 ${
          has ? "" : "border border-dashed border-dark-border2 text-dark-text3"
        }`}
        title="Set timeline (start – end)"
      >
        {has ? (
          <>
            {overdue ? <CircleAlert className="h-3 w-3 shrink-0" /> : <CalendarDays className="h-3 w-3 shrink-0" />}
            {label}
          </>
        ) : (
          <>
            <CalendarDays className="w-3 h-3" /> Set dates
          </>
        )}
      </button>
      {open && (
        <Popover anchor={btnRef} onClose={() => setOpen(false)} width={244}>
          <div className="px-2.5 pt-2 text-[9px] font-bold uppercase tracking-wider text-dark-text3">
            {!start || (start && end) ? "Pick start date" : "Pick end date"}
          </div>
          <CalendarPanel
            start={start}
            end={end}
            onSelect={(iso) => {
              if (!start || (start && end)) {
                onChange(iso, ""); // first click ? new start
              } else if (iso >= start) {
                onChange(start, iso); // second click ? end
                setOpen(false);
              } else {
                onChange(iso, start); // clicked before start ? swap
                setOpen(false);
              }
            }}
            onClear={() => {
              onChange("", "");
              setOpen(false);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

/** Single due date (monday "Due date" column). */
export function DueDatePill({
  due,
  done,
  onChange,
  className = "",
  plain = false,
}: {
  due?: string | null;
  done?: boolean;
  onChange: (due: string) => void;
  className?: string;
  /** monday table look: plain text + status icon, struck through when done. */
  plain?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  const d = parseDate(due);
  const overdue = isOverdue(due, done);
  const has = !!d;

  /* monday's Due date cell: plain text, green ? + strikethrough when done, red ! when overdue. */
  const plainBody = has ? (
    <>
      <span className={`text-[11px] ${done ? "line-through text-dark-text3" : "text-dark-text"}`}>{fmtShort(d!)}</span>
      {done ? (
        <Check className="w-3.5 h-3.5 shrink-0" style={{ color: DATE_OK }} />
      ) : overdue ? (
        <CircleAlert className="w-3.5 h-3.5 shrink-0" style={{ color: DATE_LATE }} />
      ) : null}
    </>
  ) : (
    <span className="text-[11px] text-dark-text3">—</span>
  );

  return (
    <div className={className}>
      <button
        ref={btnRef}
        onClick={() => setOpen((o) => !o)}
        style={!plain && has ? { background: overdue ? DATE_LATE : DATE_OK, color: "#ffffff" } : undefined}
        className={
          plain
            ? "w-full h-full min-h-[34px] px-2 flex items-center justify-center gap-1.5 hover:bg-dark-bg3/60 transition-colors cursor-pointer"
            : `w-full py-1.5 px-2 rounded-md text-[10px] font-bold tracking-wide transition-opacity hover:opacity-90 cursor-pointer flex items-center justify-center gap-1 ${
                has ? "" : "border border-dashed border-dark-border2 text-dark-text3"
              }`
        }
        title="Set due date"
      >
        {plain ? (
          plainBody
        ) : has ? (
          <>
            {overdue ? <CircleAlert className="h-3 w-3 shrink-0" /> : <CalendarDays className="h-3 w-3 shrink-0" />}
            {fmtShort(d!)}
          </>
        ) : (
          <>
            <CalendarDays className="w-3 h-3" /> Set
          </>
        )}
      </button>
      {open && (
        <Popover anchor={btnRef} onClose={() => setOpen(false)} width={244}>
          <div className="px-2.5 pt-2 text-[9px] font-bold uppercase tracking-wider text-dark-text3">Due date</div>
          <CalendarPanel
            start={due}
            onSelect={(iso) => {
              onChange(iso);
              setOpen(false);
            }}
            onClear={() => {
              onChange("");
              setOpen(false);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

/* ============================================================
   Editable task name — click to type (monday "start typing")
   ============================================================ */
export function EditableName({
  value,
  onSave,
  className = "",
}: {
  value: string;
  onSave: (name: string) => void;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const commit = () => {
    const v = draft.trim();
    if (v && v !== value) onSave(v);
    setEditing(false);
  };

  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") {
            setDraft(value);
            setEditing(false);
          }
        }}
        className={`w-full bg-dark-bg3 border border-dark-accent rounded px-1.5 py-0.5 text-xs font-semibold text-dark-text focus:outline-none ${className}`}
      />
    );
  }
  return (
    <button
      onClick={() => setEditing(true)}
      title="Click to rename"
      className={`text-left text-xs font-semibold text-dark-text truncate hover:text-dark-accent transition-colors ${className}`}
    >
      {value || "Untitled"}
    </button>
  );
}

/* ============================================================
   Owner avatar — initials from assigned_user
   ============================================================ */
export function OwnerAvatar({ name, className = "" }: { name?: string | null; className?: string }) {
  const initials =
    (name || "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase())
      .join("") || "";
  return (
    <div
      className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-[9px] font-bold ${
        initials ? "bg-dark-accent/20 text-dark-accent border border-dark-accent/30" : "bg-dark-bg3 text-dark-text3 border border-dark-border2"
      } ${className}`}
      title={name || "Unassigned"}
    >
      {initials || <User className="w-3.5 h-3.5" />}
    </div>
  );
}

export function OwnerPill({
  name,
  onChange,
  className = "",
  onAssignWorkOrder,
  allowCreate = true,
  people = [],
}: {
  name?: string | null;
  onChange: (owner: string) => void;
  className?: string;
  onAssignWorkOrder?: () => void;
  allowCreate?: boolean;
  /** Everyone already on the board, so a task can be handed to them in one
      click. Optional — callers that don't pass it keep the old behaviour. */
  people?: string[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const btnRef = useRef<HTMLButtonElement>(null);

  const typed = query.trim();
  const matches = people.filter((p) => p.toLowerCase().includes(typed.toLowerCase()));
  // Offer to create only when the typed name isn't already a known person.
  const canCreate = allowCreate && !!typed && !people.some((p) => p.toLowerCase() === typed.toLowerCase());

  const assign = (owner: string) => {
    onChange(owner);
    setQuery("");
    setOpen(false);
  };

  return (
    <div className={`relative flex items-center justify-center ${className}`}>
      <button
        ref={btnRef}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-dark-bg3/80 hover:bg-dark-bg3 border border-dark-border2/60 transition-all cursor-pointer max-w-full truncate"
        title={name ? `Assigned to ${name} (Click to manage)` : "Assign Owner"}
      >
        <OwnerAvatar name={name} className="!w-5 !h-5 !text-[9px] shrink-0" />
        <span className="text-xs font-semibold text-dark-text truncate">
          {name || "Unassigned"}
        </span>
      </button>
      {open && (
        <Popover anchor={btnRef} onClose={() => setOpen(false)} width={220}>
          <div className="p-2 space-y-2">
            {/* Pick an existing teammate, or type a name to add someone new. */}
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && typed) assign(typed);
              }}
              placeholder="Search or add a person..."
              className="w-full rounded-lg border border-dark-border2 bg-dark-bg3 px-2 py-1.5 text-[11px] font-semibold text-dark-text placeholder:text-dark-text3 focus:border-dark-accent focus:outline-none"
            />

            {matches.length > 0 && (
              <div className="max-h-44 space-y-0.5 overflow-y-auto">
                {matches.map((p) => (
                  <button
                    key={p}
                    onClick={() => assign(p)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-dark-bg3 ${
                      p === name ? "bg-dark-bg3" : ""
                    }`}
                  >
                    <OwnerAvatar name={p} className="!w-5 !h-5 !text-[9px] shrink-0" />
                    <span className="truncate text-[11px] font-semibold text-dark-text">{p}</span>
                    {p === name && <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                  </button>
                ))}
              </div>
            )}

            {canCreate && (
              <button
                onClick={() => assign(typed)}
                className="flex w-full items-center gap-2 rounded-lg border border-dashed border-dark-border2 px-2 py-1.5 text-left transition-colors hover:border-dark-accent hover:bg-dark-bg3"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-dark-accent/20 text-dark-accent">+</span>
                <span className="truncate text-[11px] font-semibold text-dark-text">
                  Add “{typed}”
                </span>
              </button>
            )}

            {matches.length === 0 && !canCreate && (
              <p className="px-1 py-1 text-[10px] font-medium text-dark-text3">No teammates yet — type a name to add one.</p>
            )}

            {onAssignWorkOrder && (
              <button
                onClick={() => {
                  setOpen(false);
                  onAssignWorkOrder();
                }}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-bold text-white bg-dark-accent hover:opacity-90 transition-opacity shadow-sm"
              >
                <ClipboardList className="w-4 h-4" />
                Assign work order
              </button>
            )}
            {name && (
              <button
                onClick={() => {
                  onChange("");
                  setOpen(false);
                }}
                className="w-full text-center text-xs font-bold text-red-400 hover:text-red-300 py-1.5 hover:bg-red-500/10 rounded-lg transition-colors border border-red-500/20"
              >
                Unassign (Remove Work Order)
              </button>
            )}
          </div>
        </Popover>
      )}
    </div>
  );
}

/* ============================================================
   Shared Media, Links and File Upload helpers
   ============================================================ */

export function toHref(url: string) {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (/^(https?:|mailto:|tel:|data:|blob:)/i.test(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("#")) return trimmed;
  return "https://" + trimmed;
}

export function cleanLinks(values: string[]) {
  const seen = new Set<string>();
  return values
    .map((value) => value.trim())
    .filter(Boolean)
    .filter((value) => {
      const key = value.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export async function attachmentFilesToUrls(files: FileList | File[], kind: "image" | "video") {
  const acceptedFiles = Array.from(files).filter((file) => file.type.startsWith(kind + "/"));
  const urls = await Promise.all(acceptedFiles.map(readFileAsDataUrl));
  return urls.filter(Boolean);
}

export function isVideoUrl(url: string) {
  if (!url) return false;
  const trimmed = url.trim().toLowerCase();
  return (
    /^(data:video|blob:)/i.test(trimmed) ||
    /\.(mp4|webm|ogg|mov|m4v|mkv|flv|avi)(\?|#|$)/i.test(trimmed) ||
    /youtube\.com|youtu\.be/i.test(trimmed) ||
    /vimeo\.com/i.test(trimmed) ||
    /loom\.com/i.test(trimmed) ||
    /streamable\.com/i.test(trimmed) ||
    /wistia\.com/i.test(trimmed)
  );
}

export function isVideoPreviewUrl(url: string) {
  return isVideoUrl(url);
}

export function getVideoEmbedUrl(url: string): { type: "iframe" | "video"; embedUrl: string } | null {
  if (!url) return null;
  const trimmed = url.trim();

  const driveId = googleDriveFileId(trimmed);
  if (driveId) {
    return { type: "iframe", embedUrl: `https://drive.google.com/file/d/${driveId}/preview` };
  }

  const ytMatch = trimmed.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|v\/)|youtu\.be\/)([^&?#/]+)/i);
  if (ytMatch?.[1]) {
    return { type: "iframe", embedUrl: `https://www.youtube.com/embed/${ytMatch[1]}?autoplay=1` };
  }

  const vimeoMatch = trimmed.match(/(?:vimeo\.com\/(?:video\/)?)([^&?#/]+)/i);
  if (vimeoMatch?.[1]) {
    return { type: "iframe", embedUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}?autoplay=1` };
  }

  const loomMatch = trimmed.match(/loom\.com\/share\/([^&?#/]+)/i);
  if (loomMatch?.[1]) {
    return { type: "iframe", embedUrl: `https://www.loom.com/embed/${loomMatch[1]}` };
  }

  return { type: "video", embedUrl: trimmed };
}

export function googleDriveFileId(url: string) {
  const trimmed = String(url || "").trim();
  const patterns = [
    /drive\.google\.com\/file\/d\/([^/?#]+)/i,
    /drive\.google\.com\/(?:open|uc|thumbnail)\?[^#]*[?&]?id=([^&#]+)/i,
    /[?&]id=([^&#]+)/i,
  ];
  for (const pattern of patterns) {
    const match = trimmed.match(pattern);
    if (match?.[1]) return decodeURIComponent(match[1]).replace(/\s+/g, "");
  }
  return "";
}

export function mediaPreviewUrls(url: string) {
  const normalized = normalizeImageUrl(url);
  if (/dropbox\.com/i.test(normalized)) {
    const raw = normalized
      .replace(/[?&]dl=0\b/i, "")
      .replace(/[?&]dl=1\b/i, "")
      .replace(/[?&]raw=1\b/i, "");
    const sep = raw.includes("?") ? "&" : "?";
    return [
      `${raw}${sep}raw=1`,
      `${raw}${sep}dl=1`,
      normalized,
    ];
  }

  const driveId = googleDriveFileId(normalized);
  if (!driveId) return [withToken(toHref(normalized))];
  const encoded = encodeURIComponent(driveId);
  return [
    withToken(`/api/v1/drive/thumbnail/${encoded}`),
    withToken(`/api/v1/drive/file/${encoded}/stream`),
    `https://drive.google.com/thumbnail?id=${encoded}&sz=w1000`,
    `https://drive.google.com/thumbnail?id=${encoded}&sz=w800`,
    `https://drive.usercontent.google.com/download?id=${encoded}&export=view&authuser=0`,
    `https://drive.usercontent.google.com/download?id=${encoded}&export=view`,
    `https://lh3.googleusercontent.com/d/${encoded}=w1000`,
    `https://lh3.googleusercontent.com/d/${encoded}=w800`,
    `https://drive.google.com/uc?export=view&id=${encoded}`,
  ];
}

export function mediaPreviewUrl(url: string) {
  return withToken(mediaPreviewUrls(url)[0] || "");
}

export function googleDriveEmbedUrl(url: string) {
  const driveId = googleDriveFileId(url);
  return driveId ? `https://drive.google.com/file/d/${driveId}/preview` : "";
}

export function setNextImageFallback(image: HTMLImageElement, url: string) {
  const urls = mediaPreviewUrls(url);
  const nextIndex = Number(image.dataset.fallbackIndex || "0") + 1;
  if (nextIndex < urls.length) {
    image.dataset.fallbackIndex = String(nextIndex);
    image.src = withToken(urls[nextIndex]);
    return;
  }

  image.style.display = "none";
  image.parentElement?.classList.add("drive-preview-failed");
}

export function FieldLabel({ children }: { children: ReactNode }) {
  return <label className="mb-1.5 block text-[9px] font-black uppercase tracking-[0.14em] text-indigo-900/60 dark:text-indigo-200/70">{children}</label>;
}

export function DriveFallbackBadge() {
  return (
    <span className="pointer-events-none absolute inset-0 hidden items-center justify-center bg-indigo-50 text-[9px] font-black text-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300 [.drive-preview-failed_&]:flex">
      Drive
    </span>
  );
}

export function AddTile({ icon, accept, kind, onAttach }: { icon: ReactNode; accept: string; kind: "image" | "video"; onAttach: (urls: string[]) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (files: FileList | null) => {
    if (!files?.length) return;
    void attachmentFilesToUrls(files, kind).then((urls) => {
      if (urls.length) onAttach(urls);
    });
  };

  return (
    <button
      type="button"
      onClick={() => inputRef.current?.click()}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        handleFiles(event.dataTransfer.files);
      }}
      className={"flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-dashed text-slate-400 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:text-slate-400 dark:hover:border-indigo-400 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-200 " + (dragging ? "border-indigo-400 bg-indigo-50 text-indigo-600 ring-4 ring-indigo-100 dark:border-indigo-300 dark:bg-indigo-500/20 dark:ring-indigo-500/20" : "border-slate-300 bg-white dark:border-white/20 dark:bg-white/[0.03]")}
      title={kind === "image" ? "Attach images" : "Attach videos"}
    >
      {icon}
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={accept}
        className="hidden"
        onChange={(event) => {
          handleFiles(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
    </button>
  );
}

export function ImageTile({ url, onClick }: { url: string; onClick?: () => void }) {
  const content = (
    <>
      <img src={mediaPreviewUrl(url)} alt="" onError={(event) => setNextImageFallback(event.currentTarget, url)} className="h-full w-full object-cover" />
      <DriveFallbackBadge />
    </>
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className="relative inline-block h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-white/10 dark:bg-white/[0.06] cursor-pointer p-0 text-left">
        {content}
      </button>
    );
  }

  return (
    <a href={toHref(url)} target="_blank" rel="noreferrer" className="relative inline-block h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-white/10 dark:bg-white/[0.06]">
      {content}
    </a>
  );
}

export function VideoTile({ url, onClick }: { url: string; onClick?: () => void }) {
  const content = (
    <>
      {isVideoPreviewUrl(url) ? <video src={mediaPreviewUrl(url)} muted preload="metadata" className="h-full w-full object-cover opacity-70" /> : <img src={mediaPreviewUrl(url)} alt="" onError={(event) => setNextImageFallback(event.currentTarget, url)} className="h-full w-full object-cover opacity-70" />}
      <DriveFallbackBadge />
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="flex h-4 w-4 items-center justify-center rounded-full bg-black/45 text-white">
          <Play className="ml-0.5 h-3.5 w-3.5 fill-white" />
        </span>
      </span>
    </>
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className="relative inline-block h-10 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-900 dark:border-white/10 dark:bg-black/50 cursor-pointer p-0 text-left">
        {content}
      </button>
    );
  }

  return (
    <a href={toHref(url)} target="_blank" rel="noreferrer" className="relative inline-block h-10 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-900 dark:border-white/10 dark:bg-black/50">
      {content}
    </a>
  );
}

export function MultiLinkInput({ label, values, onChange, placeholder, icon, wide = false, preview = "link" }: { label: string; values: string[]; onChange: (values: string[]) => void; placeholder: string; icon: ReactNode; wide?: boolean; preview?: "link" | "image" | "video" }) {
  const [pending, setPending] = useState("");
  const items = cleanLinks(values);
  const addValue = () => {
    const parts = pending
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (!parts.length) return;
    onChange(cleanLinks([...items, ...parts]));
    setPending("");
  };

  return (
    <div>
      <FieldLabel>{label}</FieldLabel>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500">{icon}</span>
          <input
            type="text"
            value={pending}
            onChange={(event) => setPending(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addValue();
              }
            }}
            placeholder={placeholder}
            className="h-8 w-full rounded-md border border-slate-200 bg-slate-50 px-3 pl-9 text-xs font-semibold text-slate-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100 outline-none transition placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-indigo-300 focus:bg-white focus:ring-4 focus:ring-indigo-50 dark:focus:bg-white/[0.06] dark:focus:ring-indigo-500/15"
          />
        </div>
        <button type="button" onClick={addValue} className="h-8 rounded-md border border-indigo-100 bg-indigo-50 px-3 text-[10px] font-black text-indigo-600 dark:border-indigo-400/40 dark:bg-indigo-500/20 dark:text-indigo-200 transition hover:border-indigo-200 hover:bg-indigo-100">
          Add
        </button>
      </div>

      {items.length > 0 && preview === "link" ? (
        <div className={(wide ? "grid sm:grid-cols-2" : "flex flex-wrap") + " mt-1.5 gap-1.5"}>
          {items.map((url, index) => {
            const href = toHref(url);
            const shortUrl = url.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "");
            return (
              <span key={url + index} className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-indigo-100 bg-indigo-50/70 px-2 py-1 dark:border-indigo-400/40 dark:bg-indigo-500/20 text-[10px] font-medium text-indigo-800 dark:text-indigo-200">
                <a href={href} target="_blank" rel="noreferrer" title={url} className="inline-flex min-w-0 items-center gap-1 visited:text-purple-700 hover:text-indigo-600 hover:underline dark:visited:text-purple-300 dark:hover:text-indigo-200">
                  <span className="truncate">{shortUrl}</span>
                  <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-70" />
                </a>
                <button type="button" onClick={() => onChange(items.filter((_, itemIndex) => itemIndex !== index))} className="shrink-0 rounded-full p-0.5 text-slate-400 hover:bg-white hover:text-rose-500 dark:hover:bg-white/10 dark:hover:text-rose-300" aria-label="Remove link">
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}


