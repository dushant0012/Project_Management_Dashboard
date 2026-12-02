import { useEffect, useState } from "react";
import { Image as ImageIcon, Video } from "lucide-react";
import { googleDriveEmbedUrl, mediaPreviewUrl } from "../designer/pipelineShared";
import type { AssetPreviewInfo } from "./assetPreview";

interface AttachmentPreviewSurfaceProps {
  info: AssetPreviewInfo;
  url: string;
  filename: string;
  className?: string;
  iconSize?: number;
}

export default function AttachmentPreviewSurface({ info, url, filename, className = "h-full w-full", iconSize = 20 }: AttachmentPreviewSurfaceProps) {
  const [fallbackIndex, setFallbackIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const thumb = fallbackIndex < info.thumbUrls.length ? info.thumbUrls[fallbackIndex] : "";
  const directVideo = info.kind === "video" && /\.(mp4|mov|webm|ogg|m4v)(\?|#|$)/i.test(url);
  const driveEmbed = googleDriveEmbedUrl(url);

  useEffect(() => {
    setFallbackIndex(0);
    setLoaded(false);
  }, [url, filename, info.kind]);

  useEffect(() => {
    if (!thumb || loaded) return;
    const timer = window.setTimeout(() => setFallbackIndex((current) => current + 1), 2500);
    return () => window.clearTimeout(timer);
  }, [thumb, loaded]);

  if (thumb) {
    return (
      <img
        src={thumb}
        alt={filename}
        referrerPolicy="no-referrer"
        loading="lazy"
        onLoad={() => setLoaded(true)}
        onError={() => setFallbackIndex((current) => current + 1)}
        className={`${className} object-cover`}
      />
    );
  }

  if (directVideo) {
    return <video src={mediaPreviewUrl(url)} muted preload="metadata" className={`${className} object-cover`} />;
  }

  if (driveEmbed) {
    return (
      <span className={`${className} relative flex items-center justify-center overflow-hidden bg-slate-100 text-indigo-500 dark:bg-dark-bg`}>
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-[10px] font-black uppercase tracking-[0.08em] text-indigo-400">
          {info.kind === "video" ? <Video size={iconSize} /> : <ImageIcon size={iconSize} />}
          Drive preview
        </span>
        <iframe
          src={driveEmbed}
          title={filename}
          className="pointer-events-none absolute inset-0 h-full w-full border-0 bg-transparent"
          allow="autoplay; encrypted-media"
          loading="lazy"
        />
      </span>
    );
  }

  return (
    <span className={`${className} flex flex-col items-center justify-center gap-1 bg-slate-100 px-2 text-center text-[10px] font-black uppercase tracking-[0.08em] text-slate-400 dark:bg-dark-bg dark:text-dark-text3`}>
      {info.kind === "video" ? <Video size={iconSize} /> : <ImageIcon size={iconSize} />}
      Preview
    </span>
  );
}
