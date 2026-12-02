import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Crop, LoaderCircle, Play, RotateCcw, Scissors, X } from "lucide-react";
import { styleHubRequest } from "../../lib/stylehubApi";
import { effectiveAssetName, type StyleHubAsset } from "../../lib/stylehubTypes";

type CropBox = { left: number; top: number; width: number; height: number };
type CropDragMode = "move" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
type CropGesture = {
  mode: CropDragMode;
  startX: number;
  startY: number;
  crop: CropBox;
  width: number;
  height: number;
};

const MIN_CROP_PERCENT = 5;

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

const formatTime = (seconds: number) => {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${(safe - minutes * 60).toFixed(1).padStart(4, "0")}`;
};

export function StyleHubMediaEditor({ asset, mediaUrl, onClose, onSaved, onNotice }: {
  asset: StyleHubAsset;
  mediaUrl: string;
  onClose: () => void;
  onSaved: (asset: StyleHubAsset) => void;
  onNotice: (message: string) => void;
}) {
  const [crop, setCrop] = useState<CropBox>({ left: 0, top: 0, width: 100, height: 100 });
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const [duration, setDuration] = useState(0);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [saving, setSaving] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cropSurfaceRef = useRef<HTMLDivElement>(null);
  const cropGestureRef = useRef<CropGesture | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  useEffect(() => {
    const moveCrop = (event: PointerEvent) => {
      const gesture = cropGestureRef.current;
      if (!gesture) return;
      const dx = (event.clientX - gesture.startX) / gesture.width * 100;
      const dy = (event.clientY - gesture.startY) / gesture.height * 100;
      const start = gesture.crop;
      if (gesture.mode === "move") {
        setCrop({
          ...start,
          left: clamp(start.left + dx, 0, 100 - start.width),
          top: clamp(start.top + dy, 0, 100 - start.height),
        });
        return;
      }

      let left = start.left;
      let top = start.top;
      let right = start.left + start.width;
      let bottom = start.top + start.height;
      if (gesture.mode.includes("w")) left = clamp(start.left + dx, 0, right - MIN_CROP_PERCENT);
      if (gesture.mode.includes("e")) right = clamp(right + dx, left + MIN_CROP_PERCENT, 100);
      if (gesture.mode.includes("n")) top = clamp(start.top + dy, 0, bottom - MIN_CROP_PERCENT);
      if (gesture.mode.includes("s")) bottom = clamp(bottom + dy, top + MIN_CROP_PERCENT, 100);
      setCrop({ left, top, width: right - left, height: bottom - top });
    };
    const finishCrop = () => {
      if (!cropGestureRef.current) return;
      cropGestureRef.current = null;
      document.body.style.removeProperty("user-select");
      document.body.style.removeProperty("cursor");
    };
    window.addEventListener("pointermove", moveCrop);
    window.addEventListener("pointerup", finishCrop);
    window.addEventListener("pointercancel", finishCrop);
    return () => {
      window.removeEventListener("pointermove", moveCrop);
      window.removeEventListener("pointerup", finishCrop);
      window.removeEventListener("pointercancel", finishCrop);
      finishCrop();
    };
  }, []);

  const beginCropGesture = (event: ReactPointerEvent, mode: CropDragMode) => {
    const bounds = cropSurfaceRef.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    event.preventDefault();
    event.stopPropagation();
    cropGestureRef.current = {
      mode,
      startX: event.clientX,
      startY: event.clientY,
      crop: { ...crop },
      width: bounds.width,
      height: bounds.height,
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = mode === "move" ? "move" : mode === "n" || mode === "s" ? "ns-resize" : mode === "e" || mode === "w" ? "ew-resize" : mode === "ne" || mode === "sw" ? "nesw-resize" : "nwse-resize";
  };

  const applyAspect = (aspect: number) => {
    if (!imageSize.width || !imageSize.height) return;
    const imageAspect = imageSize.width / imageSize.height;
    let width = 90;
    let height = width * imageAspect / aspect;
    if (height > 90) {
      height = 90;
      width = height * aspect / imageAspect;
    }
    setCrop({ left: (100 - width) / 2, top: (100 - height) / 2, width, height });
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const path = asset.type === "image" ? "crop" : "trim";
      const body = asset.type === "image"
        ? { left: crop.left / 100, top: crop.top / 100, width: crop.width / 100, height: crop.height / 100 }
        : { start: trimStart, end: trimEnd };
      const saved = await styleHubRequest<StyleHubAsset>(`/assets/${encodeURIComponent(asset.id)}/${path}`, {
        method: "PUT",
        body: JSON.stringify(body),
        timeoutMs: 900000,
      });
      onSaved(saved);
      onNotice(asset.type === "image" ? "Image cropped successfully" : "Video trimmed successfully");
      onClose();
    } catch (error) {
      onNotice(error instanceof Error ? error.message : `Unable to ${asset.type === "image" ? "crop image" : "trim video"}`);
    } finally {
      setSaving(false);
    }
  };

  const previewTrim = () => {
    const video = videoRef.current;
    if (!video || trimEnd <= trimStart) return;
    video.currentTime = trimStart;
    void video.play();
  };

  const editor = (
    <div className="tdo-dialog-scrim fixed inset-0 z-[140] flex items-center justify-center bg-slate-950/70 p-3 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={asset.type === "image" ? "Crop image" : "Trim video"} className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 text-dark-text shadow-2xl">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-dark-border px-5">
          <div className="flex min-w-0 items-center gap-2">
            {asset.type === "image" ? <Crop size={18} className="text-indigo-500" /> : <Scissors size={18} className="text-indigo-500" />}
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">{asset.type === "image" ? "Crop image" : "Trim video"}</h2>
              <p className="truncate text-[11px] text-dark-text3">{effectiveAssetName(asset)}</p>
            </div>
          </div>
          <button type="button" disabled={saving} onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg border border-dark-border hover:bg-dark-bg3 disabled:opacity-50" aria-label="Close media editor"><X size={16} /></button>
        </header>

        <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-4 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div className="flex min-h-[360px] items-center justify-center overflow-hidden rounded-xl border border-dark-border bg-black/90 p-3">
            {asset.type === "image" ? (
              <div ref={cropSurfaceRef} className="relative inline-block max-h-[66vh] max-w-full overflow-hidden">
                <img src={mediaUrl} alt={effectiveAssetName(asset)} onLoad={(event) => setImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} className="block max-h-[66vh] max-w-full select-none object-contain" draggable={false} />
                <div
                  className="absolute cursor-move border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.58)] touch-none"
                  style={{ left: `${crop.left}%`, top: `${crop.top}%`, width: `${crop.width}%`, height: `${crop.height}%` }}
                  onPointerDown={(event) => beginCropGesture(event, "move")}
                  title="Drag to move the crop area"
                >
                  <span className="absolute left-1/3 top-0 h-full border-l border-white/50" />
                  <span className="absolute left-2/3 top-0 h-full border-l border-white/50" />
                  <span className="absolute left-0 top-1/3 w-full border-t border-white/50" />
                  <span className="absolute left-0 top-2/3 w-full border-t border-white/50" />
                  <span onPointerDown={(event) => beginCropGesture(event, "nw")} className="absolute -left-2 -top-2 h-4 w-4 cursor-nwse-resize rounded-full border-2 border-indigo-600 bg-white shadow" />
                  <span onPointerDown={(event) => beginCropGesture(event, "n")} className="absolute -top-2 left-1/2 h-4 w-4 -translate-x-1/2 cursor-ns-resize rounded-full border-2 border-indigo-600 bg-white shadow" />
                  <span onPointerDown={(event) => beginCropGesture(event, "ne")} className="absolute -right-2 -top-2 h-4 w-4 cursor-nesw-resize rounded-full border-2 border-indigo-600 bg-white shadow" />
                  <span onPointerDown={(event) => beginCropGesture(event, "e")} className="absolute -right-2 top-1/2 h-4 w-4 -translate-y-1/2 cursor-ew-resize rounded-full border-2 border-indigo-600 bg-white shadow" />
                  <span onPointerDown={(event) => beginCropGesture(event, "se")} className="absolute -bottom-2 -right-2 h-4 w-4 cursor-nwse-resize rounded-full border-2 border-indigo-600 bg-white shadow" />
                  <span onPointerDown={(event) => beginCropGesture(event, "s")} className="absolute -bottom-2 left-1/2 h-4 w-4 -translate-x-1/2 cursor-ns-resize rounded-full border-2 border-indigo-600 bg-white shadow" />
                  <span onPointerDown={(event) => beginCropGesture(event, "sw")} className="absolute -bottom-2 -left-2 h-4 w-4 cursor-nesw-resize rounded-full border-2 border-indigo-600 bg-white shadow" />
                  <span onPointerDown={(event) => beginCropGesture(event, "w")} className="absolute -left-2 top-1/2 h-4 w-4 -translate-y-1/2 cursor-ew-resize rounded-full border-2 border-indigo-600 bg-white shadow" />
                </div>
              </div>
            ) : (
              <video ref={videoRef} src={mediaUrl} controls playsInline preload="metadata" className="max-h-[66vh] max-w-full rounded-lg" onLoadedMetadata={(event) => { const value = event.currentTarget.duration; setDuration(value); setTrimStart(0); setTrimEnd(value); }} onTimeUpdate={(event) => { if (trimEnd && event.currentTarget.currentTime >= trimEnd) event.currentTarget.pause(); }} />
            )}
          </div>

          <aside className="space-y-4 rounded-xl border border-dark-border bg-dark-bg p-4">
            {asset.type === "image" ? (
              <>
                <div>
                  <p className="mb-2 text-xs font-semibold">Aspect ratio</p>
                  <div className="grid grid-cols-4 gap-1.5">
                    <button type="button" onClick={() => setCrop({ left: 0, top: 0, width: 100, height: 100 })} className="rounded-md border border-dark-border px-2 py-1.5 text-[11px] hover:bg-dark-bg3">Full</button>
                    <button type="button" onClick={() => applyAspect(1)} className="rounded-md border border-dark-border px-2 py-1.5 text-[11px] hover:bg-dark-bg3">1:1</button>
                    <button type="button" onClick={() => applyAspect(4 / 5)} className="rounded-md border border-dark-border px-2 py-1.5 text-[11px] hover:bg-dark-bg3">4:5</button>
                    <button type="button" onClick={() => applyAspect(9 / 16)} className="rounded-md border border-dark-border px-2 py-1.5 text-[11px] hover:bg-dark-bg3">9:16</button>
                  </div>
                </div>
                <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/10 p-3 text-[11px] leading-5 text-dark-text">
                  Drag the crop box directly over the image. Pull any corner or side handle to resize it.
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-md bg-dark-bg3 px-2.5 py-2"><span className="text-dark-text3">Position</span><div className="mt-0.5 font-medium">{Math.round(crop.left)}%, {Math.round(crop.top)}%</div></div>
                  <div className="rounded-md bg-dark-bg3 px-2.5 py-2"><span className="text-dark-text3">Crop size</span><div className="mt-0.5 font-medium">{Math.round(crop.width)}% × {Math.round(crop.height)}%</div></div>
                </div>
                {imageSize.width > 0 && <p className="rounded-md bg-dark-bg3 px-2.5 py-2 text-[11px] text-dark-text3">Output: {Math.max(1, Math.round(imageSize.width * crop.width / 100))} × {Math.max(1, Math.round(imageSize.height * crop.height / 100))} px</p>}
              </>
            ) : (
              <>
                <div className="rounded-lg bg-dark-bg3 p-3 text-center">
                  <p className="text-[11px] text-dark-text3">Selected segment</p>
                  <p className="mt-1 text-lg font-semibold">{formatTime(trimStart)} – {formatTime(trimEnd)}</p>
                  <p className="text-[11px] text-dark-text3">{formatTime(Math.max(0, trimEnd - trimStart))} duration</p>
                </div>
                <label className="block">
                  <span className="mb-1 flex justify-between text-[11px] font-medium"><span>Start</span><span>{formatTime(trimStart)}</span></span>
                  <input type="range" min="0" max={Math.max(0, trimEnd - 0.1)} step="0.1" value={trimStart} onChange={(event) => { const value = Number(event.target.value); setTrimStart(value); if (videoRef.current) videoRef.current.currentTime = value; }} className="w-full accent-indigo-500" />
                  <button type="button" onClick={() => { const current = videoRef.current?.currentTime || 0; setTrimStart(Math.min(current, trimEnd - 0.1)); }} className="mt-1 text-[11px] font-medium text-indigo-500 hover:underline">Set start from playhead</button>
                </label>
                <label className="block">
                  <span className="mb-1 flex justify-between text-[11px] font-medium"><span>End</span><span>{formatTime(trimEnd)}</span></span>
                  <input type="range" min={Math.min(duration, trimStart + 0.1)} max={duration || 0.1} step="0.1" value={trimEnd} onChange={(event) => { const value = Number(event.target.value); setTrimEnd(value); if (videoRef.current) videoRef.current.currentTime = value; }} className="w-full accent-indigo-500" />
                  <button type="button" onClick={() => { const current = videoRef.current?.currentTime || duration; setTrimEnd(Math.max(current, trimStart + 0.1)); }} className="mt-1 text-[11px] font-medium text-indigo-500 hover:underline">Set end from playhead</button>
                </label>
                <button type="button" disabled={!duration || trimEnd - trimStart < 0.1} onClick={previewTrim} className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-dark-border px-3 py-2 text-xs font-medium hover:bg-dark-bg3 disabled:opacity-50"><Play size={14} /> Preview selection</button>
              </>
            )}
          </aside>
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-dark-border px-5 py-3">
          <button type="button" disabled={saving} onClick={() => asset.type === "image" ? setCrop({ left: 0, top: 0, width: 100, height: 100 }) : (setTrimStart(0), setTrimEnd(duration))} className="inline-flex items-center gap-2 rounded-lg border border-dark-border px-3 py-2 text-xs font-medium hover:bg-dark-bg3 disabled:opacity-50"><RotateCcw size={14} /> Reset</button>
          <div className="flex items-center gap-2">
            <button type="button" disabled={saving} onClick={onClose} className="rounded-lg border border-dark-border px-4 py-2 text-xs font-medium hover:bg-dark-bg3 disabled:opacity-50">Cancel</button>
            <button type="button" disabled={saving || !mediaUrl || (asset.type === "video" && (!duration || trimEnd - trimStart < 0.1))} onClick={() => { void save(); }} className="inline-flex min-w-32 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
              {saving ? <LoaderCircle size={14} className="animate-spin" /> : asset.type === "image" ? <Crop size={14} /> : <Scissors size={14} />}
              {saving ? (asset.type === "image" ? "Cropping…" : "Trimming…") : (asset.type === "image" ? "Save crop" : "Save trim")}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );

  return createPortal(editor, document.body);
}
