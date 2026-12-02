import "./ui/PageSkeleton.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

type CachedImage = { image: HTMLImageElement; ready: boolean; loaded: Promise<HTMLImageElement> };
const images = new Map<string, CachedImage>();
const MAX_IMAGES = 8;

// Retain decoded image elements, not just URLs. Reusing the element also avoids
// requesting an external image again when its server disables HTTP caching.
function loadImage(src: string, priority: "high" | "low" = "low"): CachedImage {
  const cached = images.get(src);
  if (cached) {
    images.delete(src);
    images.set(src, cached);
    if (priority === "high") cached.image.fetchPriority = priority;
    return cached;
  }
  const image = new Image();
  image.decoding = "async";
  image.fetchPriority = priority;
  const entry: CachedImage = {
    image, ready: false,
    loaded: new Promise<HTMLImageElement>((resolve, reject) => {
      image.onload = async () => {
        try { await image.decode(); } catch { /* Loaded images can still be displayed if decode is unsupported. */ }
        entry.ready = true;
        resolve(image);
      };
      image.onerror = () => reject(new Error("Image unavailable"));
    }),
  };
  images.set(src, entry);
  while (images.size > MAX_IMAGES) images.delete(images.keys().next().value!);
  void entry.loaded.catch(() => {
    if (images.get(src) === entry) images.delete(src);
  });
  image.src = src;
  return entry;
}

export function preloadStyleHubImage(asset: { type: string; url: string }) {
  if (asset.type === "image" && document.visibilityState === "visible") loadImage(asset.url);
}

/** At most two neighbors, only after the selected image is ready on a media tab. */
export function useStyleHubImageNeighbors(
  assets: ReadonlyArray<{ type: string; url: string }>, index: number, active: boolean,
) {
  const selected = assets[index];
  const current = selected?.type === "image" ? selected.url : undefined;
  const previous = assets.length > 1 ? assets[(index - 1 + assets.length) % assets.length] : undefined;
  const next = assets.length > 1 ? assets[(index + 1) % assets.length] : undefined;
  const previousUrl = previous?.type === "image" ? previous.url : undefined;
  const nextUrl = next?.type === "image" ? next.url : undefined;
  useEffect(() => {
    if (!active || !current) return;
    let cancelled = false;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      void loadImage(current, "high").loaded.then(() => {
        if (cancelled) return;
        timer = window.setTimeout(() => {
          if (cancelled || document.visibilityState !== "visible") return;
          for (const url of new Set([previousUrl, nextUrl])) {
            if (url && url !== current) loadImage(url);
          }
        }, 150);
      }).catch(() => undefined);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [active, current, previousUrl, nextUrl]);
}

/** Show the small preview immediately, then replace it with the decoded original. */
export function StyleHubImage({ src, thumbnailSrc, alt, className, onClick, title }: {
  src: string; thumbnailSrc?: string | null; alt: string; className?: string;
  onClick?: () => void; title?: string;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const [previewSrc, setPreviewSrc] = useState<string>();
  const [readySrc, setReadySrc] = useState<string>();
  const [failedSrc, setFailedSrc] = useState<string>();
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    let cancelled = false;
    const entry = loadImage(src, "high");
    // External links may have no separate thumbnail. Reuse pixels already
    // decoded in the strip while the original viewer element is prepared.
    if (!entry.ready && (!thumbnailSrc || thumbnailSrc === src) && preview.current) {
      const absoluteSrc = new URL(src, document.baseURI).href;
      const thumbnail = Array.from(document.images).find(image =>
        image.complete && image.naturalWidth > 0 && image.currentSrc === absoluteSrc);
      const canvas = preview.current;
      const context = canvas.getContext("2d");
      if (thumbnail && context) {
        const scale = Math.min(1, 1024 / Math.max(thumbnail.naturalWidth, thumbnail.naturalHeight));
        canvas.width = Math.round(thumbnail.naturalWidth * scale);
        canvas.height = Math.round(thumbnail.naturalHeight * scale);
        context.drawImage(thumbnail, 0, 0, canvas.width, canvas.height);
        setPreviewSrc(src);
      }
    }
    const show = (image: HTMLImageElement) => {
      if (cancelled) return;
      image.className = className || "";
      image.alt = alt;
      element.replaceChildren(image);
      setReadySrc(src);
    };
    if (entry.ready) show(entry.image);
    else void entry.loaded.then(show).catch(() => { if (!cancelled) setFailedSrc(src); });
    return () => { cancelled = true; element.replaceChildren(); };
  }, [src, thumbnailSrc, alt, className]);
  return <span className="contents" onClick={onClick} title={title}>
    <canvas ref={preview} role="img" aria-label={alt} className={className}
      style={{ display: readySrc !== src && previewSrc === src ? undefined : "none" }} />
    {readySrc !== src && (thumbnailSrc && thumbnailSrc !== src
      ? <img key={src} src={thumbnailSrc} alt={alt} className={className} decoding="async" />
      : previewSrc !== src && <span role="status" aria-live="polite" aria-busy={failedSrc !== src} className={failedSrc === src ? "text-sm text-slate-400" : `${className || ""} min-h-16 inline-block tdo-skeleton-surface tdo-skeleton-block`}>{failedSrc === src ? "Image unavailable" : <span className="sr-only">Loading image</span>}</span>)}
    <span ref={host} className="contents" />
  </span>;
}
