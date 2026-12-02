import type { AttachmentOut } from "../../types/workOrders";
import { googleDriveFileId, mediaPreviewUrls } from "../designer/pipelineShared";

export type AttachmentPreviewKind = "image" | "video" | "document" | "link";

const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|svg|avif|bmp|tiff?)(\?|#|$)/i;
const VIDEO_EXT_RE = /\.(mp4|webm|ogg|mov|m4v|mkv|flv|avi)(\?|#|$)/i;
const DOCUMENT_EXT_RE = /\.(pdf|docx?|xlsx?|csv|zip|rar|txt|pptx?)(\?|#|$)/i;
const DOCUMENT_HOST_RE = /docs\.google\.com\/(spreadsheets|document|presentation|forms)\//i;
const VIDEO_HOST_RE = /youtube\.com|youtu\.be|vimeo\.com|loom\.com|streamable\.com|wistia\.com/i;
const IMAGE_HOST_RE = /googleusercontent\.com|dropbox\.com|res\.cloudinary\.com|i\.imgur\.com/i;

export interface AssetPreviewInfo {
  kind: AttachmentPreviewKind;
  href: string;
  isExternal: boolean;
  canPreview: boolean;
  thumbUrls: string[];
}

function normalizedText(value: string) {
  return String(value || "").trim().toLowerCase();
}

function explicitKind(filename = "", declaredKind = ""): AttachmentPreviewKind | null {
  const combined = normalizedText(`${declaredKind} ${filename}`);
  if (/reference\s+link|sheet|spreadsheet|document|doc\b|pdf/.test(combined)) return "document";
  if (/video|loom|youtube|vimeo|movie|mp4|mov\b/.test(combined)) return "video";
  if (/image|photo|screenshot|picture|thumbnail/.test(combined)) return "image";
  return null;
}

export function apiBase() {
  return ((import.meta as any).env?.VITE_API_URL || "").replace(/\/$/, "");
}

export function fileUrl(path: string) {
  if (!path) return "";
  if (/^(https?|data|blob):/i.test(path)) return path;
  const base = apiBase();
  if (base) return `${base}/${path.replace(/^\//, "")}`;
  return path.startsWith("/") ? path : `/${path}`;
}

export function isExternalUrl(path: string) {
  return /^https?:\/\//i.test(path || "");
}

export function youtubeThumbnailUrl(url: string) {
  const match = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|v\/|shorts\/)|youtu\.be\/)([^&?#/]+)/i);
  return match?.[1] ? `https://img.youtube.com/vi/${match[1]}/hqdefault.jpg` : "";
}

export function loomThumbnailUrls(url: string) {
  const match = url.match(/loom\.com\/(?:share|embed)\/([a-zA-Z0-9_-]+)/i);
  const id = match?.[1];
  return id ? [
    `https://cdn.loom.com/sessions/thumbnails/${id}-with-play.gif`,
    `https://cdn.loom.com/sessions/thumbnails/${id}.gif`,
  ] : [];
}

export function assetPreviewInfoFromUrl(url: string, filename = "", declaredKind = ""): AssetPreviewInfo {
  const rawPath = String(url || "").trim();
  const href = fileUrl(rawPath);
  const lowerPath = normalizedText(rawPath);
  const lowerCombined = normalizedText(`${rawPath} ${filename}`);
  const driveId = googleDriveFileId(rawPath);
  const forced = explicitKind(filename, declaredKind);

  if (forced === "document" || DOCUMENT_HOST_RE.test(rawPath) || DOCUMENT_EXT_RE.test(lowerCombined)) {
    return {
      kind: "document",
      href,
      isExternal: isExternalUrl(rawPath),
      canPreview: false,
      thumbUrls: [],
    };
  }

  const youtubeThumb = youtubeThumbnailUrl(rawPath);
  const loomThumbs = loomThumbnailUrls(rawPath);
  const videoByUrl = VIDEO_EXT_RE.test(lowerCombined) || /^(data:video|blob:)/i.test(rawPath) || VIDEO_HOST_RE.test(rawPath);
  if (forced === "video" || videoByUrl) {
    return {
      kind: "video",
      href,
      isExternal: isExternalUrl(rawPath),
      canPreview: true,
      thumbUrls: youtubeThumb ? [youtubeThumb] : driveId ? mediaPreviewUrls(rawPath) : loomThumbs,
    };
  }

  const imageByUrl = IMAGE_EXT_RE.test(lowerCombined) || /^data:image\//i.test(rawPath) || Boolean(driveId) || IMAGE_HOST_RE.test(rawPath);
  if (forced === "image" || imageByUrl) {
    return {
      kind: "image",
      href,
      isExternal: isExternalUrl(rawPath),
      canPreview: true,
      thumbUrls: driveId ? mediaPreviewUrls(rawPath) : [href],
    };
  }

  if (lowerPath.includes("drive.google.com/file/d/") || driveId) {
    return {
      kind: "image",
      href,
      isExternal: isExternalUrl(rawPath),
      canPreview: true,
      thumbUrls: mediaPreviewUrls(rawPath),
    };
  }

  return {
    kind: "link",
    href,
    isExternal: isExternalUrl(rawPath),
    canPreview: false,
    thumbUrls: [],
  };
}

export function attachmentPreviewInfo(attachment: AttachmentOut) {
  return assetPreviewInfoFromUrl(attachment.file_path || "", attachment.filename || "Asset", attachment.filename || "");
}
