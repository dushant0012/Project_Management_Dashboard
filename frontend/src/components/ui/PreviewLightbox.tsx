import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { googleDriveEmbedUrl, googleDriveFileId, getVideoEmbedUrl, isVideoUrl, mediaPreviewUrls, withToken } from "../designer/pipelineShared";

interface PreviewLightboxProps {
  url: string;
  filename: string;
  onClose: () => void;
  isVideo?: boolean;
}

export function PreviewLightbox({ url, filename, onClose, isVideo = false }: PreviewLightboxProps) {
  const ext = filename.split(".").pop()?.toLowerCase();
  const isVid = isVideo || ["mp4", "webm", "ogg", "mov", "m4v"].includes(ext || "") || isVideoUrl(url);
  const driveId = googleDriveFileId(url);
  const imageSources = useMemo(() => {
    const sources = isVid ? [url] : mediaPreviewUrls(url);
    return Array.from(new Set(sources.map((source) => withToken(source)).filter(Boolean)));
  }, [isVid, url]);
  const [imageSourceIndex, setImageSourceIndex] = useState(0);
  const src = isVid ? withToken(url) : imageSources[imageSourceIndex] || withToken(url);
  const videoPreview = isVid ? getVideoEmbedUrl(src || url) : null;
  const embed = videoPreview?.type === "iframe" ? videoPreview.embedUrl : driveId ? googleDriveEmbedUrl(url) : null;
  const videoSrc = videoPreview?.type === "video" ? withToken(videoPreview.embedUrl) : src;

  useEffect(() => {
    setImageSourceIndex(0);
  }, [url]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="preview-lightbox-active fixed inset-0 z-[99999] flex items-center justify-center bg-black/90 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="relative inline-flex max-h-[90vh] max-w-[92vw] items-center justify-center"
        onClick={e => e.stopPropagation()}
      >
        {isVid ? (
          embed ? (
            <iframe
              src={embed}
              title={filename}
              allow="autoplay; encrypted-media; fullscreen"
              allowFullScreen
              className="h-[min(75vh,640px)] w-[min(92vw,920px)] rounded-2xl border border-white/25 bg-black shadow-2xl"
            />
          ) : (
            <video
              src={videoSrc}
              controls
              autoPlay
              className="h-[min(75vh,640px)] w-[min(92vw,920px)] object-contain rounded-2xl border border-white/25 bg-black shadow-2xl"
            />
          )
        ) : (
          <img
            src={src}
            alt={filename}
            className="h-[min(75vh,640px)] w-[min(92vw,920px)] object-contain rounded-2xl border border-white/25 bg-black/50 shadow-2xl"
            onError={() => {
              setImageSourceIndex((current) => (current + 1 < imageSources.length ? current + 1 : current));
            }}
          />
        )}
        <button
          type="button"
          onClick={onClose}
          className="fixed right-6 top-6 z-[100001] flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/70 text-white shadow-2xl backdrop-blur-sm transition hover:bg-black/90 hover:scale-105 focus:outline-none focus:ring-4 focus:ring-indigo-400"
          aria-label="Close preview"
        >
          <X size={22} strokeWidth={2.5} />
        </button>
      </div>
    </div>,
    document.body
  );
}