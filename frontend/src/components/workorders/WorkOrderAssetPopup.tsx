import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import React, { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { X, Upload, Link, Download, Trash2, ExternalLink, Paperclip, Image as ImageIcon, FileText, FileSpreadsheet, File,  Maximize2, Video } from "lucide-react";
import { api } from "../../lib/api";
import type { AttachmentOut } from "../../types/workOrders";
import { PreviewLightbox } from "../ui/PreviewLightbox";
import { attachmentPreviewInfo, fileUrl } from "./assetPreview";
import AttachmentPreviewSurface from "./AttachmentPreviewSurface";

export type AssetCategory = "assigned" | "employee";

interface WorkOrderAssetPopupProps {
  workOrderId: number;
  category: AssetCategory;
  workOrderTitle?: string;
  isAdmin?: boolean;
  onClose: () => void;
  onUpdated?: () => void;
}

const CATEGORY_LABEL: Record<AssetCategory, string> = {
  assigned: "Assign Assets",
  employee: "Employee Add Assets",
};


function getFileIcon(filename: string, isLink = false) {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  if (isLink) return <Link size={16} className="text-sky-400 shrink-0" />;
  if (["jpg", "jpeg", "png", "gif", "webp", "svg", "mp4", "webm", "ogg", "mov"].includes(ext))
    return <ImageIcon size={16} className="text-blue-400 shrink-0" />;
  if (ext === "pdf") return <FileText size={16} className="text-red-400 shrink-0" />;
  if (["doc", "docx"].includes(ext)) return <FileText size={16} className="text-blue-300 shrink-0" />;
  if (["xls", "xlsx", "csv"].includes(ext)) return <FileSpreadsheet size={16} className="text-green-400 shrink-0" />;
  return <File size={16} className="text-gray-400 shrink-0" />;
}

function formatFileSize(bytes?: number) {
  if (bytes == null) return "";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function formatDate(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function WorkOrderAssetPopup({
  workOrderId,
  category,
  workOrderTitle,
  isAdmin,
  onClose,
  onUpdated,
}: WorkOrderAssetPopupProps) {
  const [attachments, setAttachments] = useState<AttachmentOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [urlTitle, setUrlTitle] = useState("");
  const [preview, setPreview] = useState<AttachmentOut | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const currentUserId = (() => {
    try {
      const u = JSON.parse(localStorage.getItem("tdo_user") || "null");
      return u?.id ?? null;
    } catch {
      return null;
    }
  })();

  const reload = useCallback(async () => {
    try {
      const a = await api.workOrders.getAttachments(workOrderId, category);
      setAttachments(a);
    } catch (e) {
      setError("Failed to load assets");
    } finally {
      setLoading(false);
    }
  }, [workOrderId, category]);

  useEffect(() => {
    reload();
  }, [reload]);

  const emitUpdated = useCallback(() => {
    onUpdated?.();
    window.dispatchEvent(new CustomEvent("workorder_updated", { detail: { workOrderId } }));
    window.dispatchEvent(new CustomEvent("refreshWorkOrders", { detail: { workOrderId } }));
  }, [onUpdated, workOrderId]);

  const canAdd = category === "employee" || !!isAdmin;
  const canDelete = (a: AttachmentOut) => Boolean(isAdmin || (currentUserId != null && Number(a.uploaded_by) === Number(currentUserId)));

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const file = e.target.files[0];
    setUploading(true);
    setError(null);
    try {
      await api.workOrders.uploadAttachment(workOrderId, file, category);
      await reload();
      emitUpdated();
    } catch {
      setError("Upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleAddUrl = async () => {
    const url = urlInput.trim();
    if (!url) return;
    try {
      await api.workOrders.addAttachmentUrl(workOrderId, url, urlTitle.trim() || url, category);
      setUrlInput("");
      setUrlTitle("");
      setShowUrlInput(false);
      await reload();
      emitUpdated();
    } catch (err: any) {
      setError(err?.message || "Failed to add URL");
    }
  };

  const handleDelete = async (a: AttachmentOut) => {
    if (!window.confirm("Delete this asset?")) return;
    try {
      await api.workOrders.deleteAttachment(workOrderId, a.id);
      setAttachments(prev => prev.filter(x => x.id !== a.id));
      emitUpdated();
    } catch (err: any) {
      setError(err?.message || "Failed to delete");
    }
  };

  const handleDownload = async (a: AttachmentOut) => {
    const url = fileUrl(a.file_path);
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const objectUrl = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = a.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(objectUrl);
    } catch {
      window.open(url, "_blank");
    }
  };

  const handlePreview = (a: AttachmentOut) => {
    const info = attachmentPreviewInfo(a);
    if (info.canPreview) {
      setPreview(a);
      return;
    }
    if (info.isExternal) {
      window.open(info.href, "_blank");
      return;
    }
    handleDownload(a);
  };


  return createPortal(
    <>
      <div className="fixed inset-0 z-[150]" onClick={onClose} />
      <div className="fixed inset-0 z-[151] flex items-center justify-center p-3 sm:p-6">
        <div className="pointer-events-auto w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-dark-border dark:bg-dark-bg2 flex flex-col max-h-[85vh]">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-dark-border">
            <div className="flex items-center gap-2 min-w-0">
              <Paperclip size={15} className={category === "assigned" ? "text-indigo-400" : "text-emerald-400"} />
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900 dark:text-dark-text">{CATEGORY_LABEL[category]}</div>
                <div className="text-[11px] text-slate-500 dark:text-dark-text3 truncate">
                  {workOrderTitle || `Work Order #${workOrderId}`} Â· {attachments.length} item{attachments.length === 1 ? "" : "s"}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {canAdd && (
                <>
                  <input type="file" ref={fileInputRef} onChange={handleUpload} className="hidden" />
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading}
                    className="flex items-center gap-1 text-xs font-semibold text-indigo-400 hover:text-indigo-300 disabled:opacity-50"
                   aria-busy={uploading}>
                    {<Upload size={14} />}  {uploading ? "Working…" : "File"} </button>
                  <button
                    onClick={() => setShowUrlInput(v => !v)}
                    className={`flex items-center gap-1 text-xs font-semibold ${showUrlInput ? "text-emerald-400" : "text-indigo-400 hover:text-indigo-300"}`}
                  >
                    <Link size={14} /> URL
                  </button>
                </>
              )}
              <button onClick={onClose} className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-dark-bg3">
                <X size={16} />
              </button>
            </div>
          </div>

          {/* Inline URL input */}
          {showUrlInput && (
            <div className="flex items-start gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-dark-border dark:bg-dark-bg3">
              <div className="flex-1 space-y-1.5">
                <input
                  type="text" placeholder="https://example.com/doc" value={urlInput}
                  onChange={e => setUrlInput(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") handleAddUrl(); if (e.key === "Escape") { setShowUrlInput(false); setUrlInput(""); setUrlTitle(""); } }}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text"
                  autoFocus
                />
                <input
                  type="text" placeholder="Title (optional)" value={urlTitle}
                  onChange={e => setUrlTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text"
                />
              </div>
              <button onClick={handleAddUrl} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500">Add</button>
              <button onClick={() => { setShowUrlInput(false); setUrlInput(""); setUrlTitle(""); }} className="rounded-lg px-3 py-1.5 text-xs text-slate-500 hover:text-slate-700 dark:text-dark-text3">Cancel</button>
            </div>
          )}

          {error && <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-600 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400">{error}</div>}

          {/* List */}
          <div className="flex-1 overflow-y-auto p-4 custom-scrollbar">
            {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Work Order Asset Popup" kind="media" rows={4} />}>{loading ? null : attachments.length === 0 ? (
              <div className="py-12 text-center">
                <Paperclip size={28} className="mx-auto mb-2 text-slate-300 dark:text-dark-text3" />
                <p className="text-xs font-medium text-slate-400 dark:text-dark-text3">No {CATEGORY_LABEL[category].toLowerCase()} yet</p>
                {canAdd && <p className="mt-1 text-[11px] text-slate-400 dark:text-dark-text3">Use File or URL above to add one.</p>}
              </div>
            ) : (
              /* â”€â”€ All categories: image thumbnail grid for images/videos, file-row for others â”€â”€ */
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {attachments.map((a) => {
                  const info = attachmentPreviewInfo(a);
                  const isMedia = info.kind === "image" || info.kind === "video";
                  if (isMedia) {
                    return (
                      <div
                        key={a.id}
                        className="group relative flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50 shadow-sm transition-all hover:shadow-md dark:border-dark-border dark:bg-dark-bg3"
                      >
                        <div
                          className="drive-preview-fallback relative flex h-32 w-full cursor-pointer items-center justify-center overflow-hidden bg-slate-200 dark:bg-dark-bg"
                          onClick={() => handlePreview(a)}
                        >
                          <AttachmentPreviewSurface info={info} url={a.file_path} filename={a.filename} iconSize={28} />
                          {info.kind === "video" ? <span className="absolute rounded-full bg-slate-950/75 px-2 py-1 text-[10px] font-black text-white">PLAY</span> : null}
                          <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handlePreview(a);
                              }}
                              className="rounded-full bg-white/20 p-1.5 text-white transition-colors hover:bg-white/40"
                              title="Full Preview"
                            >
                              <Maximize2 size={14} />
                            </button>
                            {info.isExternal && (
                              <a
                                href={info.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="rounded-full bg-white/20 p-1.5 text-white transition-colors hover:bg-white/40"
                                title="Open Link"
                              >
                                <ExternalLink size={14} />
                              </a>
                            )}
                            {canDelete(a) && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDelete(a);
                                }}
                                className="rounded-full bg-rose-600/80 p-1.5 text-white transition-colors hover:bg-rose-600"
                                title="Delete"
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-1 flex-col justify-between bg-white p-2 dark:bg-dark-bg2">
                          <div className="truncate text-xs font-bold text-slate-800 dark:text-dark-text" title={a.filename}>
                            {a.filename}
                          </div>
                          <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-slate-400 dark:text-dark-text3">
                            <span className="truncate">{a.uploaded_by_name || "Staff"}</span>
                            <span className="shrink-0">{formatDate(a.uploaded_at)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div key={a.id} className="group col-span-full flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-dark-border dark:bg-dark-bg">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-100 dark:border-dark-border">
                        {getFileIcon(a.filename, info.isExternal)}
                      </div>
                      <div className="min-w-0 flex-1">
                        {info.isExternal ? (
                          <a href={info.href} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 truncate text-sm font-semibold text-sky-400 hover:underline">
                            {a.filename}
                          </a>
                        ) : (
                          <button onClick={() => handlePreview(a)} className="flex max-w-full items-center gap-2 truncate text-sm font-semibold text-indigo-400 hover:underline">
                            {a.filename}
                          </button>
                        )}
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-400 dark:text-dark-text3">
                          {!info.isExternal && a.file_size ? <span>{formatFileSize(a.file_size)} · </span> : null}
                          <span>{a.uploaded_by_name}</span>
                          <span>· {formatDate(a.uploaded_at)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                        <button
                          onClick={() => info.isExternal ? window.open(info.href, "_blank") : handleDownload(a)}
                          className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-dark-bg3"
                          title={info.isExternal ? "Open link" : "Download"}
                        >
                          {info.isExternal ? <ExternalLink size={14} /> : <Download size={14} />}
                        </button>
                        {canDelete(a) && (
                          <button
                            onClick={() => handleDelete(a)}
                            className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-500/10"
                            title="Delete"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}</PageLoadingBoundary>}
          </div>
        </div>
      </div>

      {preview && <PreviewLightbox url={fileUrl(preview.file_path)} filename={preview.filename} isVideo={attachmentPreviewInfo(preview).kind === "video"} onClose={() => setPreview(null)} />}
    </>,
    document.body
  );
}





