import {
       Film,  
       
 Clock } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Copy, Download, ExternalLink, ImagePlus, Link2, Plus, ShieldCheck, Trash2, UploadCloud, Video as VideoIcon } from "lucide-react";
import {
  FilePickButton, Lightbox, ZoomBadge,
  DropVeil, GLASS_CARD, GLASS_CHROME, GLASS_FIELD, GLASS_ICON_BTN,
  GLASS_PRIMARY_BTN, PILL, PILL_META, SEGMENT_WRAP, deletePanelMedia,
  downloadHref, formatBytes, hostOf, mediaSrc, newId, panelMediaId,
  prepareImageForUpload, probeImage, resolveVideoSource, segmentBtn, serviceOf,
  uploadPanelMedia, useCopy, useFileDrop,
} from "./mediaShared";
import type { WidgetBodyProps } from "./types";

/* Media Creation — one tool holding the three things a creative task collects:
   the images, the videos, and the pile of links to everything else. Three pills
   rather than three widgets, because they are the same shelf viewed three ways
   and nobody wants three cards down the panel. */

type Pill = "images" | "videos" | "resources";

export type MediaImage = {
  id: string; src: string; origin: "url" | "file"; name: string;
  width?: number; height?: number; bytes?: number; format?: string;
};

export type MediaVideo = {
  id: string; src: string; origin: "url" | "file"; name: string;
  /** Seconds, filled in once the player reports metadata. */
  duration?: number;
  width?: number; height?: number; bytes?: number;
};

export type MediaResource = { id: string; url: string; title: string; tag: string };

const hasId = (v: unknown) => !!v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string";
const listOf = <T,>(value: unknown, extra: (v: unknown) => boolean): T[] =>
  Array.isArray(value) ? (value.filter((v) => hasId(v) && extra(v)) as T[]) : [];

const IMAGE_ACCEPT = "image/png,image/jpeg,image/jpg,image/webp,image/gif,image/avif";
const VIDEO_ACCEPT = "video/mp4,video/webm,video/ogg,video/quicktime";

/* Label + count only. An icon per tab pushed "Resource Links" past the 344px
   panel width and truncated it to "Reso...", and the label already says what
   the tab is. */
const PILLS: { key: Pill; label: string }[] = [
  { key: "images", label: "Images" },
  { key: "videos", label: "Videos" },
  { key: "resources", label: "Resource Links" },
];

const secondsToClock = (s?: number) => {
  if (!s || !Number.isFinite(s)) return "";
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

const RESOURCE_TAGS = ["Moodboard", "Specs", "Figma", "Drive", "Reference", "Supplier"];

export function MediaCreationBody({ settings, onSettingsChange }: WidgetBodyProps) {
  const pill: Pill = ["images", "videos", "resources"].includes(String(settings.pill))
    ? (settings.pill as Pill)
    : "images";

  const images = listOf<MediaImage>(settings.images, (v) => typeof (v as MediaImage).src === "string");
  const videos = listOf<MediaVideo>(settings.videos, (v) => typeof (v as MediaVideo).src === "string");
  const resources = listOf<MediaResource>(settings.resources, (v) => typeof (v as MediaResource).url === "string");

  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<MediaImage | null>(null);
  const { copied, copy } = useCopy();

  const setPill = (next: Pill) => { setUrl(""); setError(null); onSettingsChange({ pill: next }); };

  const storedCount = useMemo(
    () => [...images, ...videos].filter((m) => m.origin === "file").length,
    [images, videos],
  );

  /* ── ingest ────────────────────────────────────────────────────────────── */

  const addImageFiles = async (files: File[]) => {
    setBusy(true); setError(null);
    const added: MediaImage[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        const prepared = await prepareImageForUpload(file);
        const saved = await uploadPanelMedia(prepared.blob, prepared.filename, {
          width: prepared.width, height: prepared.height,
        });
        added.push({
          id: newId(), src: saved.url, origin: "file", name: file.name,
          width: prepared.width, height: prepared.height, bytes: saved.byte_size,
          format: (file.type.split("/")[1] || "img").toUpperCase(),
        });
      } catch (e) {
        failed.push(`${file.name} - ${e instanceof Error ? e.message : "upload failed"}`);
      }
    }
    if (added.length) onSettingsChange({ images: [...images, ...added] });
    if (failed.length) setError(failed.join(" · "));
    setBusy(false);
  };

  /* Videos upload untouched - re-encoding video in the browser is slow and
     lossy, and the server accepts up to 25MB. Above that the widget says to put
     it in Drive and paste the link, which is the honest answer rather than a
     card that plays now and is gone after a reload. */
  const addVideoFiles = async (files: File[]) => {
    setBusy(true); setError(null);
    const added: MediaVideo[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        const saved = await uploadPanelMedia(file, file.name);
        added.push({
          id: newId(), src: saved.url, origin: "file",
          name: file.name, bytes: saved.byte_size,
        });
      } catch (e) {
        failed.push(`${file.name} - ${e instanceof Error ? e.message : "upload failed"}`);
      }
    }
    if (added.length) onSettingsChange({ videos: [...videos, ...added] });
    if (failed.length) setError(failed.join(" · "));
    setBusy(false);
  };

  /* Remove the card first, then the bytes: a failed cleanup leaves orphaned
     bytes rather than a card pointing at nothing. */
  const removeImage = (img: MediaImage) => {
    onSettingsChange({ images: images.filter((m) => m.id !== img.id) });
    const stored = panelMediaId(img.src);
    if (stored) void deletePanelMedia(stored);
  };
  const removeVideo = (vid: MediaVideo) => {
    onSettingsChange({ videos: videos.filter((v) => v.id !== vid.id) });
    const stored = panelMediaId(vid.src);
    if (stored) void deletePanelMedia(stored);
  };

  const addFromUrl = async () => {
    const clean = url.trim();
    if (!clean) return;
    setBusy(true); setError(null);
    try {
      if (pill === "images") {
        const { width, height } = await probeImage(clean);
        onSettingsChange({
          images: [...images, {
            id: newId(), src: clean, origin: "url",
            name: clean.split("/").pop()?.split("?")[0] || "Linked image",
            width, height, bytes: 0,
            format: (clean.match(/\.(png|jpe?g|webp|gif|avif)/i)?.[1] || "link").toUpperCase(),
          }],
        });
      } else if (pill === "videos") {
        const source = resolveVideoSource(clean);
        if (source.kind === "unknown") {
          setError("That link is not a video we can play. Use MP4/WebM, YouTube, Vimeo, Loom or Drive.");
          setBusy(false);
          return;
        }
        onSettingsChange({
          videos: [...videos, {
            id: newId(), src: clean, origin: "url",
            name: hostOf(clean) || "Linked video", bytes: 0,
          }],
        });
      } else {
        onSettingsChange({
          resources: [...resources, {
            id: newId(), url: clean,
            title: hostOf(clean) || "New link",
            tag: serviceOf(clean).label,
          }],
        });
      }
      setUrl("");
    } catch {
      setError("That link did not load. Check it opens in a new tab.");
    } finally {
      setBusy(false);
    }
  };

  const dropTarget = pill === "videos" ? addVideoFiles : addImageFiles;
  const { isOver, handlers } = useFileDrop(
    dropTarget,
    (f) => (pill === "videos" ? f.type.startsWith("video/") : f.type.startsWith("image/")),
  );

  const placeholder = pill === "images" ? "Paste an image link…"
    : pill === "videos" ? "Paste MP4, YouTube, Vimeo, Loom or Drive link…"
      : "Paste any resource link…";

  return (
    <div className="relative flex h-full min-h-0 flex-col gap-2" {...(pill === "resources" ? {} : handlers)}>
      {isOver && pill !== "resources" && <DropVeil />}
      {/* ── header: segmented pills + status, on one frosted bar ── */}
      <div className={`${GLASS_CHROME} flex shrink-0 items-center gap-1.5 rounded-full p-1`}>
        <div className={`${SEGMENT_WRAP} min-w-0 flex-1 justify-between !border-0 !bg-transparent !p-0 !shadow-none`}>
          {PILLS.map((p) => {
            const on = pill === p.key;
            const count = p.key === "images" ? images.length : p.key === "videos" ? videos.length : resources.length;
            return (
              <button
                key={p.key}
                type="button"
                onClick={() => setPill(p.key)}
                aria-pressed={on}
                title={p.label}
                className={`${segmentBtn(on)} min-w-0 shrink !py-1.5 !text-[10.5px]`}
              >
                <span className="truncate">{p.label}</span>
                {count > 0 && (
                  <span className={`shrink-0 rounded-full px-1.5 text-[8.5px] font-black ${on ? "bg-indigo-500/15 text-indigo-600 dark:bg-white/15 dark:text-white" : "bg-slate-900/[0.07] text-slate-500 dark:bg-white/10 dark:text-dark-text3"}`}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {busy && (
          <span className={`${PILL} shrink-0 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300`}>
            <Clock className="h-2.5 w-2.5" /> uploading
          </span>
        )}
        {storedCount > 0 && !busy && (
          <span
            className={`${PILL} shrink-0 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300`}
            title="Stored on the server — survives a hard refresh"
          >
            <ShieldCheck className="h-2.5 w-2.5" /> {storedCount}
          </span>
        )}
      </div>

      {/* ── ingest bar ── */}
      <div className="shrink-0 space-y-1.5">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addFromUrl(); } }}
              placeholder={placeholder}
              className={`${GLASS_FIELD} w-full py-1.5 pl-7 pr-3 text-[11px]`}
            />
          </div>
          <button
            type="button"
            onClick={() => void addFromUrl()}
            disabled={busy || !url.trim()}
            title="Add from link"
            className={`${GLASS_PRIMARY_BTN} h-7 w-7`}
           aria-busy={busy}>
            {<Plus className="h-3.5 w-3.5" />}
          {busy && <span className="sr-only">Working…</span>}</button>
          {pill !== "resources" && (
            <FilePickButton
              accept={pill === "videos" ? VIDEO_ACCEPT : IMAGE_ACCEPT}
              onFiles={dropTarget}
              className={`${GLASS_ICON_BTN} h-7 w-7 text-slate-500 hover:text-indigo-600 dark:text-dark-text3`}
            >
              {pill === "videos" ? <VideoIcon className="h-3.5 w-3.5" /> : <ImagePlus className="h-3.5 w-3.5" />}
            </FilePickButton>
          )}
        </div>

        {error && (
          <p className="flex items-start gap-1.5 rounded-xl border border-rose-300/50 bg-rose-500/[0.08] px-2.5 py-1.5 text-[10px] text-rose-600 shadow-[inset_0_1px_0_rgba(255,255,255,.6)] dark:border-rose-400/20 dark:text-rose-300">
            <AlertTriangle className="mt-px h-3 w-3 shrink-0" />{error}
          </p>
        )}
      </div>

      {/* ── body ── */}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto pr-1">

        {/* IMAGES */}
        {pill === "images" && (
          images.length === 0 ? (
            <EmptyDrop isOver={isOver} label="Drop images here" hint="or paste a link above" />
          ) : (
            /* auto-fill, not a fixed column count: with grid-cols-2 each tile
               grew to half the tool width, so widening the tool into a custom
               tab produced enormous previews. Now the tile stays put and the
               number of columns changes instead. */
            <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
              {images.map((img) => (
                <figure key={img.id} className={`group/card overflow-hidden rounded-2xl transition-all duration-200 hover:-translate-y-px ${GLASS_CARD}`}>
                  <button
                    type="button"
                    onClick={() => setZoom(img)}
                    className="group/thumb relative block aspect-square w-full overflow-hidden bg-slate-100 dark:bg-dark-bg3 cursor-zoom-in"
                  >
                    <img src={mediaSrc(img.src)} alt={img.name} loading="lazy" className="h-full w-full object-cover" />
                    <ZoomBadge />
                  </button>
                  <figcaption className="p-1.5">
                    <p className="truncate text-[9.5px] font-semibold text-slate-700 dark:text-dark-text2" title={img.name}>
                      {img.name}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {img.format && <span className={PILL_META}>{img.format}</span>}
                      {img.width ? <span className={PILL_META}>{img.width}×{img.height}</span> : null}
                      <span className={img.origin === "file"
                        ? `${PILL_META} !bg-emerald-500/10 !text-emerald-600 dark:!text-emerald-300`
                        : `${PILL_META} !bg-sky-500/10 !text-sky-600 dark:!text-sky-300`}>
                        {img.origin === "file" ? formatBytes(img.bytes) || "saved" : "linked"}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100">
                      <IconBtn onClick={() => void copy(img.src, img.id)} label="Copy link">
                        {copied === img.id ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                      </IconBtn>
                      <IconBtn onClick={() => downloadHref(img.src, img.name)} label="Download">
                        <Download className="h-3 w-3" />
                      </IconBtn>
                      <button
                        type="button"
                        onClick={() => removeImage(img)}
                        aria-label={`Remove ${img.name}`}
                        className="ml-auto grid h-5 w-5 place-items-center rounded text-slate-400 transition-colors hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </figcaption>
                </figure>
              ))}
            </div>
          )
        )}

        {/* VIDEOS */}
        {pill === "videos" && (
          videos.length === 0 ? (
            <EmptyDrop isOver={isOver} label="Drop videos here" hint="MP4/WebM, or paste a YouTube, Vimeo, Loom or Drive link" />
          ) : (
            /* Same fix as the image grid: one full-width column meant the player
               scaled with the tool. A 240px minimum keeps a single column in the
               narrow panel and adds columns when there is room. */
            <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2">
              {videos.map((vid) => {
                const source = resolveVideoSource(vid.src);
                return (
                  <article key={vid.id} className={`group/card overflow-hidden rounded-2xl transition-all duration-200 hover:-translate-y-px ${GLASS_CARD}`}>
                    <div className="aspect-video w-full overflow-hidden rounded-t-2xl bg-black">
                      {source.kind === "embed" ? (
                        <iframe
                          src={source.src}
                          title={vid.name}
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; picture-in-picture; fullscreen"
                          allowFullScreen
                          className="h-full w-full border-0"
                        />
                      ) : (
                        /* Native controls give play, pause, mute, scrub and
                           fullscreen for free, and stay keyboard accessible. */
                        <video
                          src={mediaSrc(source.src)}
                          controls
                          preload="metadata"
                          onLoadedMetadata={(e) => {
                            const el = e.currentTarget;
                            if (vid.duration && vid.width) return;
                            onSettingsChange({
                              videos: videos.map((v) => (v.id === vid.id
                                ? { ...v, duration: el.duration, width: el.videoWidth, height: el.videoHeight }
                                : v)),
                            });
                          }}
                          className="h-full w-full"
                        />
                      )}
                    </div>
                    <div className="p-1.5">
                      <p className="truncate text-[9.5px] font-semibold text-slate-700 dark:text-dark-text2" title={vid.name}>
                        {vid.name}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className={`${PILL_META} !bg-violet-500/10 !text-violet-600 dark:!text-violet-300`}>
                          {source.kind === "embed" ? hostOf(vid.src) || "embed" : vid.origin === "url" ? "link" : "local"}
                        </span>
                        {secondsToClock(vid.duration) && <span className={PILL_META}>{secondsToClock(vid.duration)}</span>}
                        {vid.width ? <span className={PILL_META}>{vid.width}×{vid.height}</span> : null}
                        {formatBytes(vid.bytes) && <span className={PILL_META}>{formatBytes(vid.bytes)}</span>}
                      </div>
                      <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100">
                        <IconBtn onClick={() => void copy(vid.src, vid.id)} label="Copy link">
                          {copied === vid.id ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                        </IconBtn>
                        <IconBtn onClick={() => downloadHref(vid.src, vid.name)} label="Download">
                          <Download className="h-3 w-3" />
                        </IconBtn>
                        <IconBtn onClick={() => window.open(mediaSrc(vid.src), "_blank", "noopener")} label="Open">
                          <ExternalLink className="h-3 w-3" />
                        </IconBtn>
                        <button
                          type="button"
                          onClick={() => removeVideo(vid)}
                          aria-label={`Remove ${vid.name}`}
                          className="ml-auto grid h-5 w-5 place-items-center rounded text-slate-400 transition-colors hover:text-rose-500 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )
        )}

        {/* RESOURCES */}
        {pill === "resources" && (
          resources.length === 0 ? (
            <div className={`${GLASS_CHROME} grid h-full min-h-[150px] place-items-center rounded-2xl px-4 text-center`}>
              <div>
                <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-gradient-to-b from-white to-slate-100 text-slate-400 shadow-[0_2px_8px_-2px_rgba(15,23,42,.2),inset_0_1px_0_rgba(255,255,255,1)] dark:from-white/[0.12] dark:to-white/[0.04] dark:text-dark-text3">
                  <Link2 className="h-5 w-5" />
                </span>
                <p className="mt-2.5 text-[11.5px] font-bold text-slate-700 dark:text-dark-text">No links yet</p>
                <p className="mt-0.5 text-[10px] text-slate-400 dark:text-dark-text3">
                  Figma boards, Drive folders, Canva templates, supplier sheets.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              {resources.map((res) => {
                const look = serviceOf(res.url);
                const patch = (change: Partial<MediaResource>) =>
                  onSettingsChange({ resources: resources.map((r) => (r.id === res.id ? { ...r, ...change } : r)) });
                return (
                  <article key={res.id} className={`group/card flex items-start gap-2 rounded-2xl p-2 transition-all duration-200 hover:-translate-y-px ${GLASS_CARD}`}>
                    <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full shadow-[inset_0_1px_0_rgba(255,255,255,.6)] ${look.tone}`}>
                      <look.Icon className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <input
                        value={res.title}
                        onChange={(e) => patch({ title: e.target.value })}
                        placeholder="Title this link"
                        className="w-full truncate rounded-lg border border-transparent bg-transparent px-1.5 py-px text-[11px] font-bold text-slate-800 outline-none transition-all hover:border-slate-200/80 hover:bg-white/60 focus:border-indigo-400/70 focus:bg-white/90 dark:text-dark-text dark:hover:border-white/10 dark:hover:bg-white/5"
                      />
                      <input
                        value={res.url}
                        onChange={(e) => patch({ url: e.target.value })}
                        className="w-full truncate rounded-lg border border-transparent bg-transparent px-1.5 py-px text-[9px] text-slate-400 outline-none transition-all hover:border-slate-200/80 hover:bg-white/60 focus:border-indigo-400/70 focus:bg-white/90 dark:text-dark-text3 dark:hover:border-white/10 dark:hover:bg-white/5"
                      />
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <select
                          value={RESOURCE_TAGS.includes(res.tag) ? res.tag : ""}
                          onChange={(e) => patch({ tag: e.target.value || res.tag })}
                          className="rounded-full bg-slate-900/[0.06] px-2 py-[2px] text-[8.5px] font-black uppercase tracking-wider text-slate-600 outline-none transition-colors hover:bg-slate-900/10 dark:bg-white/[0.08] dark:text-dark-text2 cursor-pointer"
                        >
                          <option value="">{res.tag || "Tag"}</option>
                          {RESOURCE_TAGS.map((t) => <option key={t} value={t}>{t}</option>)}
                        </select>
                        <div className="ml-auto flex items-center gap-0.5 opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100">
                          <IconBtn onClick={() => void copy(res.url, res.id)} label="Copy link">
                            {copied === res.id ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                          </IconBtn>
                          <button
                            type="button"
                            onClick={() => onSettingsChange({ resources: resources.filter((r) => r.id !== res.id) })}
                            aria-label={`Remove ${res.title}`}
                            className="grid h-5 w-5 place-items-center rounded text-slate-400 transition-colors hover:text-rose-500 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                    <a
                      href={res.url.startsWith("http") ? res.url : `https://${res.url}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open resource"
                      className={`${GLASS_ICON_BTN} h-8 w-8 text-slate-500 hover:text-indigo-600 dark:text-dark-text3`}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </article>
                );
              })}
            </div>
          )
        )}
      </div>

      {zoom && <Lightbox src={zoom.src} alt={zoom.name} onClose={() => setZoom(null)} />}
    </div>
  );
}

/* Declared at module scope, not inside MediaCreationBody. A component defined
   during render is a new type on every render, so React throws the old button
   away and mounts a fresh one each time — which cancels the hover transition
   mid-fade and re-runs its effects for nothing. */
function IconBtn({ onClick, label, children }: { onClick: () => void; label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="grid h-5 w-5 place-items-center rounded text-slate-400 transition-colors hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-dark-bg3 dark:hover:text-dark-accent cursor-pointer"
    >
      {children}
    </button>
  );
}

function EmptyDrop({ isOver, label, hint }: { isOver: boolean; label: string; hint: string }) {
  return (
    <div
      className={`${GLASS_CHROME} grid h-full min-h-[150px] place-items-center rounded-2xl px-4 text-center transition-all duration-300 ${
        isOver ? "ring-2 ring-inset ring-indigo-400/70" : ""
      }`}
    >
      <div>
        <span className={`mx-auto grid h-11 w-11 place-items-center rounded-full bg-gradient-to-b from-white to-slate-100 shadow-[0_2px_8px_-2px_rgba(15,23,42,.2),inset_0_1px_0_rgba(255,255,255,1)] dark:from-white/[0.12] dark:to-white/[0.04] ${
          isOver ? "text-indigo-500" : "text-slate-400 dark:text-dark-text3"
        }`}>
          <UploadCloud className="h-5 w-5" />
        </span>
        <p className="mt-2.5 text-[11.5px] font-bold text-slate-700 dark:text-dark-text">
          {isOver ? "Release to add" : label}
        </p>
        <p className="mt-0.5 text-[10px] text-slate-400 dark:text-dark-text3">{hint}</p>
      </div>
    </div>
  );
}
