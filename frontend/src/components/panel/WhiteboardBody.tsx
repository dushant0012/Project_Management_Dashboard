import { Clock } from "lucide-react";
import { useMemo, useState } from "react";
import { AlertTriangle, GripVertical, ImagePlus, LayoutGrid, Link2, Plus, Rows3, ShieldCheck, Trash2, UploadCloud } from "lucide-react";
import {
  AutoTextarea, DropVeil, FilePickButton, GLASS_CARD, GLASS_CHROME, GLASS_FIELD,
  GLASS_ICON_BTN, GLASS_PRIMARY_BTN, Lightbox, NOTE_SPINE, NOTE_SURFACE, PILL,
  PILL_META, SEGMENT_WRAP, ZoomBadge, deletePanelMedia, formatBytes, mediaSrc,
  newId, panelMediaId, prepareImageForUpload, probeImage, segmentBtn,
  uploadPanelMedia, useFileDrop,
} from "./mediaShared";
import type { WidgetBodyProps } from "./types";

/* Whiteboard — a scrolling column of image + note pairs.

   Every card is one picture and the thing somebody needs to say about it, side
   by side, in the order the team chose. Both ingest routes (paste a link, drop
   a file) produce the same card, because a reviewer should not be able to tell
   how the picture arrived. */

export type WhiteboardItem = {
  id: string;
  /** A pasted https link, or /api/panel-media/{id} for an uploaded file.
   *  Never the bytes themselves — see mediaShared for why that matters. */
  src: string;
  origin: "url" | "file";
  name: string;
  width?: number;
  height?: number;
  /** Size on the server; shown on the card, costs nothing in this browser. */
  bytes?: number;
  note: string;
};

const isItem = (v: unknown): v is WhiteboardItem =>
  !!v && typeof v === "object"
  && typeof (v as WhiteboardItem).id === "string"
  && typeof (v as WhiteboardItem).src === "string";

const itemsOf = (value: unknown): WhiteboardItem[] =>
  Array.isArray(value) ? value.filter(isItem) : [];

type Layout = "list" | "grid";

const LAYOUTS: { key: Layout; label: string; Icon: typeof Rows3 }[] = [
  { key: "list", label: "List", Icon: Rows3 },
  { key: "grid", label: "Grid", Icon: LayoutGrid },
];

const IMAGE_ACCEPT = "image/png,image/jpeg,image/jpg,image/webp,image/gif,image/avif";
const isImageFile = (f: File) => f.type.startsWith("image/");

export function WhiteboardBody({ settings, onSettingsChange }: WidgetBodyProps) {
  const items = itemsOf(settings.items);

  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<WhiteboardItem | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  /* Once the container became edge-resizable, a single 84px-thumbnail column
     stretched across a 1200px custom tab looked broken. Grid is the same cards
     reflowed, so the order the team dragged into still reads left-to-right. */
  const layout: Layout = settings.layout === "grid" ? "grid" : "list";

  const write = (next: WhiteboardItem[]) => onSettingsChange({ items: next });

  const uploadedCount = useMemo(() => items.filter((it) => it.origin === "file").length, [items]);

  /* ── ingest ────────────────────────────────────────────────────────────── */

  const addUrl = async () => {
    const clean = url.trim();
    if (!clean) return;
    setBusy(true);
    setError(null);
    try {
      const { width, height } = await probeImage(clean);
      write([
        ...items,
        {
          id: newId(),
          src: clean,
          origin: "url",
          name: clean.split("/").pop()?.split("?")[0] || "Linked image",
          width, height, bytes: 0, note: "",
        },
      ]);
      setUrl("");
    } catch {
      setError("That link did not load as an image. Check it opens in a new tab.");
    } finally {
      setBusy(false);
    }
  };

  /* Shrink, upload, then remember the URL. Nothing is added to the board until
     the server has the bytes — a card that renders now but 404s after a reload
     is worse than a visible failure. */
  const addFiles = async (files: File[]) => {
    setBusy(true);
    setError(null);
    const added: WhiteboardItem[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        const prepared = await prepareImageForUpload(file);
        const saved = await uploadPanelMedia(prepared.blob, prepared.filename, {
          width: prepared.width,
          height: prepared.height,
        });
        added.push({
          id: newId(),
          src: saved.url,
          origin: "file",
          name: file.name,
          width: prepared.width,
          height: prepared.height,
          bytes: saved.byte_size,
          note: "",
        });
      } catch (e) {
        failed.push(`${file.name} — ${e instanceof Error ? e.message : "upload failed"}`);
      }
    }
    if (added.length) write([...items, ...added]);
    if (failed.length) setError(failed.join(" · "));
    setBusy(false);
  };

  /* Drop the card, then drop the bytes. Order matters: if the delete call fails
     the board is still correct and only some unreferenced bytes linger. */
  const removeItem = (item: WhiteboardItem) => {
    write(items.filter((it) => it.id !== item.id));
    const storedId = panelMediaId(item.src);
    if (storedId) void deletePanelMedia(storedId);
  };

  const { isOver, handlers } = useFileDrop(addFiles, isImageFile);

  /* ── reorder ───────────────────────────────────────────────────────────── */

  /* The grip is the only draggable element, never the card. A draggable card
     stops you typing in the textarea inside it after the first character — the
     browser reads the next keypress-drag as the start of a drag. Sticky Notes
     hit this exact bug already; the fix is the same one. */
  const move = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0) return;
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to > from ? to - 1 : to, 0, moved);
    write(next);
  };

  const patch = (id: string, change: Partial<WhiteboardItem>) =>
    write(items.map((it) => (it.id === id ? { ...it, ...change } : it)));

  const marker = (index: number) =>
    dragFrom !== null && dropAt === index ? (
      <div className="my-1 h-0.5 rounded-full bg-indigo-500 shadow-[0_0_8px_rgba(99,102,241,.7)]" />
    ) : null;

  /* Grid mode reflows the cards, so the trailing drop zone and the closing
     marker belong outside the grid rather than as extra cells in it. */
  const isGrid = layout === "grid";

  return (
    <div className="relative flex h-full min-h-0 flex-col gap-2" {...handlers}>
      {isOver && <DropVeil />}
      {/* ── header: everything pill-shaped, on one frosted bar ── */}
      <div className={`${GLASS_CHROME} flex shrink-0 items-center gap-1.5 rounded-full px-1.5 py-1`}>
        <span className={`${PILL} bg-gradient-to-b from-cyan-400/20 to-cyan-500/10 text-cyan-700 dark:text-cyan-300`}>
          {items.length} {items.length === 1 ? "card" : "cards"}
        </span>
        {uploadedCount > 0 && (
          <span className={`${PILL} bg-emerald-500/10 text-emerald-600 dark:text-emerald-300`} title="Stored on the server — survives a hard refresh">
            <ShieldCheck className="h-2.5 w-2.5" /> {uploadedCount} saved
          </span>
        )}
        {busy && (
          <span className={`${PILL} bg-indigo-500/10 text-indigo-600 dark:text-indigo-300`}>
            <Clock className="h-2.5 w-2.5" /> uploading
          </span>
        )}
        <div className={`${SEGMENT_WRAP} ml-auto`}>
          {LAYOUTS.map((l) => {
            const on = layout === l.key;
            return (
              <button
                key={l.key}
                type="button"
                onClick={() => onSettingsChange({ layout: l.key })}
                aria-pressed={on}
                title={`${l.label} view`}
                className={segmentBtn(on)}
              >
                <l.Icon className="h-3 w-3" />
                {l.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── ingest bar ── */}
      <div className="shrink-0 space-y-1.5">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addUrl(); } }}
              placeholder="Paste an image link…"
              className={`${GLASS_FIELD} w-full py-1.5 pl-7 pr-3 text-[11px]`}
            />
          </div>
          <button
            type="button"
            onClick={() => void addUrl()}
            disabled={busy || !url.trim()}
            title="Add image from link"
            className={`${GLASS_PRIMARY_BTN} h-7 w-7`}
           aria-busy={busy}>
            {<Plus className="h-3.5 w-3.5" />}
          {busy && <span className="sr-only">Working…</span>}</button>
          <FilePickButton
            accept={IMAGE_ACCEPT}
            onFiles={addFiles}
            className={`${GLASS_ICON_BTN} h-7 w-7 text-slate-500 hover:text-indigo-600 dark:text-dark-text3`}
          >
            <ImagePlus className="h-3.5 w-3.5" />
          </FilePickButton>
        </div>

        {error && (
          <p className="flex items-start gap-1.5 rounded-xl border border-rose-300/50 bg-rose-500/[0.08] px-2.5 py-1.5 text-[10px] text-rose-600 shadow-[inset_0_1px_0_rgba(255,255,255,.6)] dark:border-rose-400/20 dark:text-rose-300">
            <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
            {error}
          </p>
        )}

      </div>

      {/* ── the board ── */}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto pr-1">
        {items.length === 0 ? (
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
                {isOver ? "Release to add" : "Drop images here"}
              </p>
              <p className="mt-0.5 text-[10px] text-slate-400 dark:text-dark-text3">
                or paste a link above — each image gets its own note
              </p>
            </div>
          </div>
        ) : (
          <div
            onDragEnd={() => { setDragFrom(null); setDropAt(null); }}
            className={layout === "grid" ? "grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2" : ""}
          >
            {items.map((item, i) => (
              <div
                key={item.id}
                onDragOver={(e) => {
                  if (dragFrom === null) return;
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  setDropAt(e.clientY < box.top + box.height / 2 ? i : i + 1);
                }}
                onDrop={(e) => {
                  if (dragFrom === null) return;
                  e.preventDefault();
                  e.stopPropagation();
                  move(dragFrom, dropAt ?? i);
                  setDragFrom(null);
                  setDropAt(null);
                }}
              >
                {marker(i)}
                <article
                  className={`group/card relative mb-2 grid grid-cols-[auto_84px_minmax(0,1fr)] gap-2 rounded-2xl p-2 transition-all duration-200 ${GLASS_CARD} ${
                    dragFrom === i
                      ? "scale-[.98] opacity-40 ring-2 ring-indigo-400"
                      : "hover:-translate-y-px hover:shadow-[0_2px_4px_rgba(15,23,42,.06),0_12px_28px_-14px_rgba(15,23,42,.35),inset_0_1px_0_rgba(255,255,255,.9)]"
                  }`}
                >
                  <div
                    draggable
                    onDragStart={() => setDragFrom(i)}
                    title="Drag to reorder"
                    className="flex w-4 cursor-grab items-start justify-center pt-1.5 text-slate-300 opacity-60 transition-all hover:text-indigo-500 group-hover/card:opacity-100 active:cursor-grabbing dark:text-dark-text3"
                  >
                    <GripVertical className="h-3.5 w-3.5" />
                  </div>

                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => setZoom(item)}
                      title="Open full size"
                      className="group/thumb relative block aspect-square w-full overflow-hidden rounded-xl bg-slate-100 shadow-[0_1px_3px_rgba(15,23,42,.14),inset_0_0_0_1px_rgba(255,255,255,.5)] transition-transform duration-200 hover:scale-[1.02] dark:bg-dark-bg3 cursor-zoom-in"
                    >
                      <img src={mediaSrc(item.src)} alt={item.name} loading="lazy" className="h-full w-full object-cover" />
                      <ZoomBadge />
                    </button>
                    <p className="mt-1.5 truncate text-[9px] font-bold text-slate-700 dark:text-dark-text2" title={item.name}>
                      {item.name}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {item.width ? <span className={PILL_META}>{item.width}×{item.height}</span> : null}
                      <span className={item.origin === "file"
                        ? `${PILL_META} !bg-emerald-500/10 !text-emerald-600 dark:!text-emerald-300`
                        : `${PILL_META} !bg-sky-500/10 !text-sky-600 dark:!text-sky-300`}>
                        {item.origin === "file" ? formatBytes(item.bytes) || "saved" : "linked"}
                      </span>
                    </div>
                  </div>

                  <div className="relative flex min-w-0 flex-col">
                    <span className={NOTE_SPINE} aria-hidden />
                    <div className="pl-2">
                      <AutoTextarea
                        value={item.note}
                        onChange={(note) => patch(item.id, { note })}
                        placeholder="Notes, feedback, retouch instructions…"
                        className={NOTE_SURFACE}
                      />
                    </div>
                    <div className="mt-auto flex items-center justify-end gap-1 pl-2 pt-1.5 opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100">
                      {item.note.trim() && (
                        <span className={`${PILL_META} !bg-amber-500/10 !text-amber-600 dark:!text-amber-300`}>
                          {item.note.trim().split(/\s+/).length} words
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => removeItem(item)}
                        aria-label={`Remove ${item.name}`}
                        title="Remove card"
                        className={`${GLASS_ICON_BTN} h-5 w-5 text-slate-400 hover:!bg-rose-500 hover:text-white`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>
                </article>
              </div>
            ))}
            {!isGrid && marker(items.length)}
          </div>
        )}

      </div>

      {zoom && <Lightbox src={zoom.src} alt={zoom.name} onClose={() => setZoom(null)} />}
    </div>
  );
}
