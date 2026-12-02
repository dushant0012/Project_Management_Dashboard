import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type ChangeEvent, type DragEvent, type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  FileText, Figma, Github, HardDrive, Link2, Palette, PlaySquare, Video, X, ZoomIn,
} from "lucide-react";
import { withToken } from "../designer/pipelineShared";

/* Shared plumbing for the two media tools (Whiteboard, Media Creation).

   It lives in its own module rather than in widgets.tsx because both tools need
   the same four things — ingest a file, shrink it enough to be storable, show it
   full screen, and grow a textarea — and a second copy of the canvas downscaler
   would drift from the first the day either is fixed. */

export const newId = () => Math.random().toString(36).slice(2, 10);

/* ── server-side storage ──────────────────────────────────────────────────

   Uploads go to /api/panel-media and the widget remembers only the returned
   URL. That is what makes a hard refresh — or a different machine — still show
   the picture: the bytes are on the server, not in this browser.

   Widget settings were the tempting place to keep them, since settings already
   persist, but the panel writes its ENTIRE layout to localStorage on every
   change and localStorage dies near 5MB, silently taking every widget's saved
   state with it. See routes/panel_media.py for the long version. */

export type UploadedMedia = {
  id: string;
  url: string;
  filename: string;
  mime: string;
  byte_size: number;
  width?: number;
  height?: number;
};

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem("tdo_token");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Upload one file, with the dimensions we already measured so the server does
    not need an image library just to record them. */
export async function uploadPanelMedia(
  file: Blob,
  filename: string,
  dims?: { width?: number; height?: number },
): Promise<UploadedMedia> {
  const form = new FormData();
  form.append("file", file, filename);
  if (dims?.width) form.append("width", String(dims.width));
  if (dims?.height) form.append("height", String(dims.height));

  const res = await fetch("/api/panel-media", {
    method: "POST",
    headers: authHeaders(),
    body: form,
  });

  if (!res.ok) {
    /* FastAPI puts the readable reason in `detail`; show that rather than a
       bare status, because "413" tells a designer nothing. */
    const detail = await res.json().then((b) => b?.detail).catch(() => null);
    throw new Error(detail || `Upload failed (${res.status}).`);
  }
  return res.json();
}

export async function deletePanelMedia(id: string) {
  await fetch(`/api/panel-media/${id}`, { method: "DELETE", headers: authHeaders() })
    .catch(() => { /* the card is already gone from the board; orphaned bytes are not worth a retry loop */ });
}

/** Our own stored files carry an id we can clean up; links do not. */
export const panelMediaId = (url: string) =>
  url.startsWith("/api/panel-media/") ? url.split("/").pop() || null : null;

/**
 * Turn a stored src into one the browser can actually load.
 *
 * The token lives in localStorage, so a plain `<img src="/api/panel-media/x">`
 * sends no Authorization header and the route answers 401 — which renders as a
 * broken-image icon. `withToken` is the helper the rest of this dashboard
 * already uses for exactly this (Drive thumbnails, pipeline images); it appends
 * `?token=` which `auth.get_current_user` accepts as a fallback, and it leaves
 * absolute http(s), data: and blob: URLs untouched so linked images are
 * unaffected.
 *
 * Applied at RENDER time only. The token must never reach the stored value:
 * widget settings are shared with the whole team through /api/preferences, and
 * a baked-in token would both leak a credential and break every saved board the
 * moment it expired.
 */
export const mediaSrc = (src: string) => withToken(src);

/* ── liquid-glass surface tokens ───────────────────────────────────────────

   One visual language for both media tools: frosted translucent chrome, a
   specular highlight along the top edge, layered soft shadows, and pill
   geometry on anything that is a control or a label.

   `backdrop-blur` is applied ONLY to chrome — bars, overlays, pills — and never
   to the repeating cards. backdrop-filter is composited per element, so forty
   blurred cards turns a smooth scroll into single-digit fps on integrated
   graphics. Cards get translucency plus a layered shadow instead, which reads
   the same at rest for a fraction of the cost. */

/** Frosted bar / panel. Headers, toolbars, overlays. */
export const GLASS_CHROME =
  "border border-white/70 bg-white/65 backdrop-blur-xl " +
  "shadow-[0_1px_2px_rgba(15,23,42,.05),0_8px_28px_-16px_rgba(15,23,42,.28),inset_0_1px_0_rgba(255,255,255,.95)] " +
  "dark:border-white/10 dark:bg-white/[0.055] " +
  "dark:shadow-[0_8px_28px_-16px_rgba(0,0,0,.75),inset_0_1px_0_rgba(255,255,255,.09)]";

/** A repeating content card. Same look, no blur — see the note above. */
export const GLASS_CARD =
  "border border-white/80 bg-white/80 " +
  "shadow-[0_1px_2px_rgba(15,23,42,.05),0_6px_18px_-12px_rgba(15,23,42,.25),inset_0_1px_0_rgba(255,255,255,.9)] " +
  "dark:border-white/[0.09] dark:bg-white/[0.04] " +
  "dark:shadow-[0_6px_18px_-12px_rgba(0,0,0,.7),inset_0_1px_0_rgba(255,255,255,.07)]";

/** Text field, pill geometry.
 *
 *  The border is a real slate line, not white/70. A white rim on a white card
 *  is invisible — the input read as empty page with floating placeholder text.
 *  An input must announce its own edge in both themes. */
export const GLASS_FIELD =
  "rounded-full border border-slate-300/90 bg-white outline-none " +
  "shadow-[inset_0_1px_2px_rgba(15,23,42,.07)] " +
  "transition-all duration-200 text-slate-800 placeholder:text-slate-400 " +
  "hover:border-slate-400/90 " +
  "focus:border-indigo-500 focus:shadow-[0_0_0_3px_rgba(99,102,241,.18),inset_0_1px_2px_rgba(15,23,42,.05)] " +
  "dark:border-white/20 dark:bg-white/[0.08] dark:text-dark-text dark:placeholder:text-dark-text3 " +
  "dark:hover:border-white/30 dark:focus:border-indigo-400 dark:focus:bg-white/[0.12]";

/** Small uppercase label pill. */
export const PILL =
  "inline-flex items-center gap-1 rounded-full px-2 py-[3px] text-[9px] font-black uppercase tracking-[0.06em]";

/** Neutral meta pill for card captions. */
export const PILL_META =
  "inline-flex items-center rounded-full bg-slate-900/[0.055] px-1.5 py-[1.5px] text-[8.5px] font-bold " +
  "text-slate-500 dark:bg-white/[0.08] dark:text-dark-text3";

/** Circular icon button with a glass rim. */
export const GLASS_ICON_BTN =
  "grid shrink-0 place-items-center rounded-full border border-white/70 bg-white/70 backdrop-blur-md " +
  "shadow-[0_1px_2px_rgba(15,23,42,.06),inset_0_1px_0_rgba(255,255,255,.9)] " +
  "transition-all duration-200 hover:bg-white hover:shadow-[0_2px_8px_-2px_rgba(15,23,42,.2)] " +
  "active:scale-95 cursor-pointer " +
  "dark:border-white/10 dark:bg-white/[0.07] dark:hover:bg-white/[0.12]";

/** The one filled control per surface. */
export const GLASS_PRIMARY_BTN =
  "grid shrink-0 place-items-center rounded-full bg-gradient-to-b from-indigo-500 to-indigo-600 text-white " +
  "shadow-[0_2px_8px_-2px_rgba(79,70,229,.6),inset_0_1px_0_rgba(255,255,255,.35)] " +
  "transition-all duration-200 hover:from-indigo-400 hover:to-indigo-500 active:scale-95 " +
  "disabled:opacity-40 disabled:shadow-none cursor-pointer disabled:cursor-not-allowed";

/** Segmented pill group. */
export const SEGMENT_WRAP =
  "flex gap-0.5 rounded-full border border-white/70 bg-white/55 p-0.5 backdrop-blur-xl " +
  "shadow-[inset_0_1px_0_rgba(255,255,255,.9),0_1px_2px_rgba(15,23,42,.05)] " +
  "dark:border-white/10 dark:bg-white/[0.05]";

export const segmentBtn = (on: boolean) =>
  "flex items-center justify-center gap-1 rounded-full px-2 py-[3px] text-[9.5px] font-bold " +
  "transition-all duration-200 cursor-pointer " +
  (on
    ? "bg-white text-indigo-600 shadow-[0_1px_3px_rgba(15,23,42,.16),inset_0_1px_0_rgba(255,255,255,1)] dark:bg-white/[0.16] dark:text-white"
    : "text-slate-500 hover:text-slate-800 dark:text-dark-text3 dark:hover:text-dark-text");

/* ── the notes surface ─────────────────────────────────────────────────────

   The note beside each picture is the thing people actually work in, so it gets
   treated as a first-class surface rather than a bare textarea: a warm
   paper-tinted panel, a soft inset so it reads as recessed, a coloured spine
   down the left edge, and a focus state that lifts it with an amber ring.

   Warm amber rather than the indigo used everywhere else — a written note is
   not a control, and giving it its own colour is what stops a wall of cards
   looking like a form. */
/* Built from standard gradient utilities rather than an arbitrary
   `bg-[linear-gradient(...)]`. A `dark:` variant of an arbitrary gradient with
   rgba() commas inside is fragile — it silently failed to override, leaving
   cream-on-cream text in dark mode. from/via/to compose with `dark:` reliably. */
export const NOTE_SURFACE =
  /* bg-transparent is load-bearing: a <textarea> has a UA default
     background-color of white, and Tailwind gradients only set
     background-image. Without it the translucent dark-mode gradient sits on
     white and renders cream-on-cream. */
  "w-full rounded-xl border border-amber-300/80 bg-transparent bg-gradient-to-br " +
  "from-amber-100 via-amber-50 to-orange-50 " +
  "px-2.5 py-2 text-[10.5px] font-medium leading-relaxed text-amber-950 " +
  "shadow-[inset_0_1px_3px_rgba(146,64,14,.1),0_1px_2px_rgba(146,64,14,.06)] " +
  "transition-all duration-200 placeholder:font-normal placeholder:text-amber-800/50 " +
  "hover:border-amber-400/90 hover:shadow-[inset_0_1px_3px_rgba(146,64,14,.12),0_2px_6px_-1px_rgba(146,64,14,.14)] " +
  "focus:border-amber-500 focus:shadow-[0_0_0_3px_rgba(245,158,11,.25),inset_0_1px_3px_rgba(146,64,14,.08)] " +
  "dark:border-amber-400/30 dark:from-amber-500/20 dark:via-amber-600/10 dark:to-orange-500/5 " +
  "dark:text-amber-50 dark:placeholder:text-amber-200/45 " +
  "dark:shadow-[inset_0_1px_3px_rgba(0,0,0,.3)] " +
  "dark:hover:border-amber-400/50 dark:focus:border-amber-400/80";

/** The coloured spine that marks a note block as a note block. */
export const NOTE_SPINE =
  "absolute inset-y-1 left-0 w-[3px] rounded-full bg-gradient-to-b from-amber-400 via-amber-500 to-orange-500 " +
  "shadow-[0_0_6px_rgba(245,158,11,.5)] opacity-80 transition-opacity duration-200 " +
  "group-hover/card:opacity-100 dark:from-amber-300 dark:via-amber-400 dark:to-orange-400";

/** Full-surface "release to drop" overlay, shown only while a file is over the
    tool. Replaces the permanent dashed strip that used to sit under the cards
    occupying space for something only relevant mid-drag. */
export function DropVeil({ label = "Release to add" }: { label?: string }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-2xl bg-indigo-500/[0.09] backdrop-blur-[3px] ring-2 ring-inset ring-indigo-400/70">
      <span className={`${GLASS_CHROME} rounded-full px-3.5 py-1.5 text-[11px] font-bold text-indigo-600 dark:text-indigo-200`}>
        {label}
      </span>
    </div>
  );
}

/* ── size accounting ───────────────────────────────────────────── */

export function formatBytes(bytes?: number) {
  if (!bytes || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ── ingest ─────────────────────────────────────────────────────── */

/** Natural dimensions of an already-loadable image, without drawing it.
 *
 *  Deliberately does NOT set crossOrigin. It used to, and that silently broke
 *  the paste-a-link path: with crossOrigin="anonymous" the browser refuses to
 *  load any image whose host does not send Access-Control-Allow-Origin, so a
 *  perfectly good link was rejected as "did not load as an image". Nothing here
 *  touches a canvas — it only reads naturalWidth/Height — and the one place
 *  that does draw to a canvas works off a same-origin blob: URL, which is never
 *  tainted. So the flag bought nothing and cost us valid links. */
export function probeImage(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error("That image could not be loaded."));
    img.src = src;
  });
}

let webpSupport: boolean | null = null;
function supportsWebp() {
  if (webpSupport !== null) return webpSupport;
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  webpSupport = c.toDataURL("image/webp").startsWith("data:image/webp");
  return webpSupport;
}

export type PreparedImage = { blob: Blob; filename: string; width: number; height: number };

/**
 * Shrink a picked image and hand back a Blob ready to upload.
 *
 * Even though the bytes now go to the server rather than into localStorage, a
 * 4000px phone photo is still 6MB nobody benefits from: it is displayed in a
 * 84px thumbnail and a lightbox that is at most one screen tall. 1600px keeps
 * the lightbox crisp on a retina display and cuts the upload by roughly 20x.
 * The reported width/height stay the ORIGINAL ones — that is what a designer
 * wants to read on the card.
 */
export async function prepareImageForUpload(
  file: File,
  maxEdge = 1600,
  quality = 0.82,
): Promise<PreparedImage> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const { width, height } = await probeImage(objectUrl);
    const scale = Math.min(1, maxEdge / Math.max(width, height));

    /* Already small enough, or a format we must not re-encode (GIF loses its
       animation, SVG is not a raster at all). Send the original. */
    if (scale === 1 || /gif|svg/i.test(file.type)) {
      return { blob: file, filename: file.name, width, height };
    }

    const img = new Image();
    img.src = objectUrl;
    await img.decode().catch(() => undefined);

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return { blob: file, filename: file.name, width, height };
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const type = supportsWebp() ? "image/webp" : "image/jpeg";
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    /* Re-encoding a flat PNG can come out bigger than the source; keep the
       smaller of the two. */
    if (!blob || blob.size >= file.size) return { blob: file, filename: file.name, width, height };

    const ext = type === "image/webp" ? "webp" : "jpg";
    return {
      blob,
      filename: `${file.name.replace(/\.[^.]+$/, "")}.${ext}`,
      width,
      height,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/* ── drop zone ────────────────────────────────────────────────────────────── */

/** True when the drag carries files, so a widget drag never opens a drop zone. */
export const isFileDrag = (e: DragEvent) =>
  Array.from(e.dataTransfer?.types ?? []).includes("Files");

export function useFileDrop(onFiles: (files: File[]) => void, accept: (f: File) => boolean) {
  const [isOver, setIsOver] = useState(false);
  const handlers = {
    onDragOver: (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setIsOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setIsOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setIsOver(false);
      const files = Array.from(e.dataTransfer.files).filter(accept);
      if (files.length) onFiles(files);
    },
  };
  return { isOver, handlers };
}

/** A hidden <input type=file> plus the button that opens it. */
export function FilePickButton({
  accept, multiple = true, onFiles, children, className = "",
}: {
  accept: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length) onFiles(files);
    /* Reset so choosing the same file twice in a row still fires onChange. */
    e.target.value = "";
  };
  return (
    <>
      <input ref={ref} type="file" accept={accept} multiple={multiple} onChange={pick} className="hidden" />
      <button type="button" onClick={() => ref.current?.click()} className={className}>
        {children}
      </button>
    </>
  );
}

/* ── lightbox ─────────────────────────────────────────────────────────────── */

/* Rendered into <body>: the panel and the task modal both clip their children,
   and a backdrop-blur ancestor breaks position:fixed. */
export function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onClick={onClose}
      className="fixed inset-0 z-[200] grid place-items-center bg-black/85 p-6 backdrop-blur-sm"
    >
      <img
        src={mediaSrc(src)}
        alt={alt}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
      />
      <button
        type="button"
        onClick={onClose}
        aria-label="Close preview"
        className="absolute right-5 top-5 grid h-9 w-9 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25 cursor-pointer"
      >
        <X className="h-4 w-4" />
      </button>
      <p className="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 truncate rounded-full bg-black/50 px-3 py-1 text-[11px] text-white/80">
        {alt}
      </p>
    </div>,
    document.body,
  );
}

export function ZoomBadge() {
  return (
    <span className="pointer-events-none absolute inset-0 grid place-items-center bg-black/0 opacity-0 transition-all group-hover/thumb:bg-black/35 group-hover/thumb:opacity-100">
      <ZoomIn className="h-5 w-5 text-white drop-shadow" />
    </span>
  );
}

/* ── auto-growing textarea ────────────────────────────────────────────────── */

export function AutoTextarea({
  value, onChange, placeholder, className = "", minHeight = 56,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  className?: string;
  minHeight?: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  /* Layout effect, not effect: measuring after paint makes the box visibly jump
     by a row on every keystroke. */
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(minHeight, el.scrollHeight)}px`;
  }, [value, minHeight]);

  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      rows={1}
      style={{ minHeight }}
      className={`w-full resize-none overflow-hidden bg-transparent outline-none ${className}`}
    />
  );
}

/* ── copy to clipboard ────────────────────────────────────────────────────── */

export function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const copy = useCallback(async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* Clipboard is blocked outside a secure context; fall back to a select. */
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch { /* nothing else to try */ }
      ta.remove();
    }
    setCopied(key);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 1400);
  }, []);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  return { copied, copy };
}

/** data: URLs cannot be opened as a tab in most browsers, so downloads go
    through an anchor with the filename attached. */
export function downloadHref(href: string, filename: string) {
  const a = document.createElement("a");
  /* Same 401 problem as <img>: a download of our own stored file needs the
     token on the URL. */
  a.href = mediaSrc(href);
  a.download = filename || "download";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/* ── link identity ────────────────────────────────────────────────────────── */

export type ServiceLook = { label: string; Icon: typeof Link2; tone: string };

/* A local table rather than a favicon service. Hitting
   google.com/s2/favicons?domain=… would leak every internal URL a team saves to
   a third party, and would break behind a strict CSP or offline. Everything
   that is not recognised gets a monogram, which never fails to render. */
const SERVICES: { test: RegExp; look: ServiceLook }[] = [
  { test: /figma\.com/i,                    look: { label: "Figma",   Icon: Figma,      tone: "bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-300" } },
  { test: /(drive|docs)\.google\.com/i,     look: { label: "Drive",   Icon: HardDrive,  tone: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300" } },
  { test: /canva\.com/i,                    look: { label: "Canva",   Icon: Palette,    tone: "bg-cyan-500/15 text-cyan-600 dark:text-cyan-300" } },
  { test: /(youtube\.com|youtu\.be)/i,      look: { label: "YouTube", Icon: PlaySquare, tone: "bg-rose-500/15 text-rose-600 dark:text-rose-300" } },
  { test: /(loom\.com|vimeo\.com)/i,        look: { label: "Video",   Icon: Video,      tone: "bg-violet-500/15 text-violet-600 dark:text-violet-300" } },
  { test: /github\.com/i,                   look: { label: "GitHub",  Icon: Github,     tone: "bg-slate-500/15 text-slate-600 dark:text-slate-300" } },
  { test: /(notion\.so|coda\.io)/i,         look: { label: "Docs",    Icon: FileText,   tone: "bg-amber-500/15 text-amber-600 dark:text-amber-300" } },
];

export function hostOf(url: string) {
  try {
    return new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function serviceOf(url: string): ServiceLook {
  const found = SERVICES.find((s) => s.test.test(url));
  if (found) return found.look;
  return { label: hostOf(url) || "Link", Icon: Link2, tone: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300" };
}

/* ── video sources ────────────────────────────────────────────────────────── */

export type VideoSource =
  | { kind: "file"; src: string }
  | { kind: "embed"; src: string }
  | { kind: "unknown"; src: string };

/** Turn a pasted link into something that will actually play in place. */
export function resolveVideoSource(raw: string): VideoSource {
  const url = raw.trim();
  if (!url) return { kind: "unknown", src: url };
  if (url.startsWith("data:video") || url.startsWith("blob:")) return { kind: "file", src: url };
  if (/\.(mp4|webm|ogg|mov)(\?|$)/i.test(url)) return { kind: "file", src: url };

  const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/i);
  if (yt) return { kind: "embed", src: `https://www.youtube.com/embed/${yt[1]}` };

  const vimeo = url.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
  if (vimeo) return { kind: "embed", src: `https://player.vimeo.com/video/${vimeo[1]}` };

  const loom = url.match(/loom\.com\/(?:share|embed)\/([\w-]+)/i);
  if (loom) return { kind: "embed", src: `https://www.loom.com/embed/${loom[1]}` };

  /* Drive share links only play from the /preview form. */
  const drive = url.match(/drive\.google\.com\/file\/d\/([\w-]+)/i);
  if (drive) return { kind: "embed", src: `https://drive.google.com/file/d/${drive[1]}/preview` };

  return { kind: "unknown", src: url };
}
