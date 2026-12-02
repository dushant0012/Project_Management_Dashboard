import {            Video , Clock } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { Upload, Link, Download, Trash2, ExternalLink, File, Image as ImageIcon, FileText, FileSpreadsheet, Paperclip } from "lucide-react";
import { api } from "../../lib/api";
import type { AttachmentOut } from "../../types/workOrders";
import { PreviewLightbox } from "../ui/PreviewLightbox";
import { attachmentPreviewInfo, fileUrl } from "./assetPreview";
import AttachmentPreviewSurface from "./AttachmentPreviewSurface";

export type AssetCategory = "assigned" | "employee";

interface WorkOrderAssetPanelsProps {
  workOrderId: number;
  attachments: AttachmentOut[];
  isAdmin: boolean;
  isCreator: boolean;
  allowEmployeeUpload: boolean;
  canUpload?: boolean;
  canDeleteAttachments?: boolean;
  onReload: () => Promise<void>;
}

const CATEGORY_META: Record<AssetCategory, { label: string; short: string; accent: string; text: string; soft: string; ring: string }> = {
  assigned: {
    label: "Assign Assets",
    short: "Assigned by admin/creator",
    accent: "bg-indigo-500",
    text: "text-indigo-400",
    soft: "bg-indigo-500/10",
    ring: "focus:ring-indigo-500 border-indigo-400/50",
  },
  employee: {
    label: "Employee Add Assets",
    short: "Uploaded by employees",
    accent: "bg-emerald-500",
    text: "text-emerald-400",
    soft: "bg-emerald-500/10",
    ring: "focus:ring-emerald-500 border-emerald-400/50",
  },
};


function getFileIcon(filename: string, isLink = false) {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  if (isLink) return <Link size={14} className="text-sky-400 shrink-0" />;
  if (["jpg", "jpeg", "png", "gif", "webp", "svg", "mp4", "webm", "ogg", "mov"].includes(ext))
    return <ImageIcon size={14} className="text-blue-400 shrink-0" />;
  if (ext === "pdf") return <FileText size={14} className="text-red-400 shrink-0" />;
  if (["doc", "docx"].includes(ext)) return <FileText size={14} className="text-blue-300 shrink-0" />;
  if (["xls", "xlsx", "csv"].includes(ext)) return <FileSpreadsheet size={14} className="text-green-400 shrink-0" />;
  return <File size={14} className="text-gray-400 shrink-0" />;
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
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

interface PanelProps {
  category: AssetCategory;
  items: AttachmentOut[];
  workOrderId: number;
  canUpload: boolean;
  canDelete: (a: AttachmentOut) => boolean;
  onReload: () => Promise<void>;
  onPreview: (a: AttachmentOut) => void;
}

function Panel({ category, items, workOrderId, canUpload, canDelete, onReload, onPreview }: PanelProps) {
  const meta = CATEGORY_META[category];
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showUrl, setShowUrl] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [urlTitle, setUrlTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const accessRef = useRef({ workOrderId, category, canUpload, canDelete, items });
  accessRef.current = { workOrderId, category, canUpload, canDelete, items };
  const readScope = `${workOrderId}:${category}`;
  const readScopeRef = useRef({ signature: readScope, version: 0 });
  if (readScopeRef.current.signature !== readScope) {
    readScopeRef.current = { signature: readScope, version: readScopeRef.current.version + 1 };
  }
  const readVersion = readScopeRef.current.version;
  const permissionScope = `${workOrderId}:${category}:${canUpload}`;
  const scopeRef = useRef({ signature: permissionScope, version: 0 });
  if (scopeRef.current.signature !== permissionScope) {
    scopeRef.current = { signature: permissionScope, version: scopeRef.current.version + 1 };
  }
  const deleteScope = `${workOrderId}:${category}:${items.filter(canDelete).map(item => item.id).sort((a, b) => a - b).join(",")}`;
  const deleteScopeRef = useRef({ signature: deleteScope, version: 0 });
  if (deleteScopeRef.current.signature !== deleteScope) {
    deleteScopeRef.current = { signature: deleteScope, version: deleteScopeRef.current.version + 1 };
  }
  const canReadNow = () => mountedRef.current && readScopeRef.current.version === readVersion
    && accessRef.current.workOrderId === workOrderId && accessRef.current.category === category;
  const canUploadNow = () => canReadNow() && accessRef.current.canUpload;
  const canDeleteNow = (asset: AttachmentOut) => canReadNow()
    && accessRef.current.items.some(item => item.id === asset.id && accessRef.current.canDelete(item));
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    setUploading(false);
    setDragging(false);
    setShowUrl(false);
    setError(null);
  }, [permissionScope]);

  const handleFile = async (file: File) => {
    if (!file || uploading || !canUploadNow()) return;
    const version = scopeRef.current.version;
    const canContinue = () => canUploadNow() && scopeRef.current.version === version;
    setUploading(true);
    setError(null);
    try {
      await api.workOrders.uploadAttachment(workOrderId, file, category);
      if (!canContinue()) return;
      await onReload();
    } catch (err: any) {
      if (canContinue()) setError(err?.message || "Upload failed");
    } finally {
      if (canContinue()) setUploading(false);
    }
  };

  const handleAddUrl = async () => {
    const url = urlInput.trim();
    if (!url || !canUploadNow()) return;
    const version = scopeRef.current.version;
    const canContinue = () => canUploadNow() && scopeRef.current.version === version;
    try {
      await api.workOrders.addAttachmentUrl(workOrderId, url, urlTitle.trim() || url, category);
      if (!canContinue()) return;
      await onReload();
      if (!canContinue()) return;
      setUrlInput("");
      setUrlTitle("");
      setShowUrl(false);
    } catch (err: any) {
      if (canContinue()) setError(err?.message || "Failed to add URL");
    }
  };

  const handleDelete = async (a: AttachmentOut) => {
    if (!canDeleteNow(a)) return;
    if (!window.confirm("Delete this asset?")) return;
    if (!canDeleteNow(a)) return;
    const version = deleteScopeRef.current.version;
    const canContinue = () => canDeleteNow(a) && deleteScopeRef.current.version === version;
    try {
      await api.workOrders.deleteAttachment(workOrderId, a.id);
      if (!canContinue()) return;
      await onReload();
    } catch (err: any) {
      if (canContinue()) setError(err?.message || "Failed to delete");
    }
  };

  const handleDownload = async (a: AttachmentOut) => {
    if (!canReadNow()) return;
    const url = fileUrl(a.file_path);
    try {
      const res = await fetch(url);
      if (!canReadNow()) return;
      const blob = await res.blob();
      if (!canReadNow()) return;
      const objectUrl = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = a.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(objectUrl);
    } catch {
      if (canReadNow()) window.open(url, "_blank");
    }
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/[0.03]">
      {/* Panel header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3.5 py-2.5 dark:border-white/10">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${meta.soft} ${meta.text}`}>
            {category === "assigned" ? <Paperclip size={13} /> : <Upload size={13} />}
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-bold text-slate-900 dark:text-dark-text">{meta.label}</div>
            <div className="truncate text-[10px] text-slate-400 dark:text-dark-text3">{meta.short}</div>
          </div>
        </div>
        <span className={`shrink-0 rounded-full ${meta.soft} ${meta.text} px-2 py-0.5 text-[10px] font-bold tabular-nums`}>
          {items.length}
        </span>
      </div>

      {/* Drop zone / URL */}
      {canUpload && (
        <div className="border-b border-slate-200 px-3.5 py-2.5 dark:border-white/10">
          <input type="file" ref={fileInputRef} className="hidden" onChange={e => {
            const f = e.target.files?.[0];
            if (f) handleFile(f);
            e.target.value = "";
          }} />
          <div
            role="button"
            tabIndex={0}
            onClick={() => { if (canUploadNow()) fileInputRef.current?.click(); }}
            onKeyDown={e => { if (canUploadNow() && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); fileInputRef.current?.click(); } }}
            onDragOver={e => { e.preventDefault(); if (canUploadNow()) setDragging(true); }}
            onDragLeave={e => { e.preventDefault(); setDragging(false); }}
            onDrop={e => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) handleFile(f);
            }}
            className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-3 py-4 text-center transition-all cursor-pointer
              ${dragging
                ? `border-indigo-400 bg-indigo-500/10 ring-2 ring-indigo-400/30`
                : `border-slate-300 hover:border-slate-400 dark:border-white/15 dark:hover:border-white/30`}`}
          >
            {uploading ? (
              <>
                <Clock size={16} className={`${meta.text} `} />
                <span className={`text-[11px] font-bold ${meta.text}`}>Uploading...</span>
              </>
            ) : (
              <>
                <Upload size={16} className={`${meta.text}`} />
                <span className="text-[11px] font-semibold text-slate-600 dark:text-dark-text2">
                  Drop files here or <span className={`${meta.text} underline`}>browse</span>
                </span>
              </>
            )}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-400 dark:text-dark-text3">
              {dragging ? "Release to upload" : "Files are auto-tagged to this section"}
            </span>
            <button
              onClick={() => { if (canUploadNow()) setShowUrl(v => !v); }}
              className={`flex items-center gap-1 text-[11px] font-semibold ${showUrl ? meta.text : "text-slate-400 hover:text-slate-600 dark:hover:text-dark-text2"}`}
            >
              <Link size={11} /> {showUrl ? "Hide URL" : "Add URL"}
            </button>
          </div>
          {showUrl && (
            <div className="mt-2 space-y-1.5 rounded-xl bg-slate-50 p-2 dark:bg-black/30">
              <input
                type="text" placeholder="https://example.com/doc" value={urlInput}
                onChange={e => setUrlInput(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") handleAddUrl(); if (e.key === "Escape") { setShowUrl(false); setUrlInput(""); setUrlTitle(""); } }}
                className={`w-full rounded-lg border bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 dark:bg-dark-bg dark:text-dark-text ${meta.ring}`}
                autoFocus
              />
              <div className="flex items-center gap-1.5">
                <input
                  type="text" placeholder="Title (optional)" value={urlTitle}
                  onChange={e => setUrlTitle(e.target.value)}
                  className={`flex-1 rounded-lg border bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 dark:bg-dark-bg dark:text-dark-text ${meta.ring}`}
                />
                <button onClick={handleAddUrl} className={`rounded-lg px-3 py-1.5 text-xs font-semibold text-white ${meta.accent} hover:opacity-90`}>Add</button>
              </div>
            </div>
          )}
          {error && <div className="mt-2 rounded-lg bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-400">{error}</div>}
        </div>
      )}

      {/* List */}
      <div className="max-h-[260px] min-h-[120px] flex-1 space-y-1.5 overflow-y-auto p-2 custom-scrollbar">
        {items.length === 0 ? (
          <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1 text-center">
            <Paperclip size={18} className="text-slate-300 dark:text-dark-text3" />
            <span className="text-[11px] font-medium text-slate-400 dark:text-dark-text3">No assets yet</span>
          </div>
        ) : (
          items.map(a => {
            const info = attachmentPreviewInfo(a);
            const isMedia = info.kind === "image" || info.kind === "video";
            return (
              <div key={a.id} className="group flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white p-2 dark:border-white/10 dark:bg-white/[0.03]">
                {isMedia ? (
                  <button
                    onClick={() => { if (canReadNow()) onPreview(a); }}
                    className="relative h-12 w-12 shrink-0 cursor-pointer overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-white/10"
                    title="Preview"
                  >
                    <AttachmentPreviewSurface info={info} url={a.file_path} filename={a.filename} iconSize={17} />
                    {info.kind === "video" ? <span className="absolute bottom-1 right-1 rounded bg-slate-950/70 px-1 text-[8px] font-black text-white">PLAY</span> : null}
                  </button>
                ) : (
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-100 dark:border-white/10">
                    {getFileIcon(a.filename, info.isExternal)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  {info.isExternal && !isMedia ? (
                    <a href={info.href} target="_blank" rel="noopener noreferrer" className="block truncate text-xs font-semibold text-sky-400 hover:underline cursor-pointer">
                      {a.filename}
                    </a>
                  ) : (
                    <button onClick={() => { if (canReadNow()) { if (isMedia) onPreview(a); else void handleDownload(a); } }} className="block max-w-full truncate text-xs font-semibold text-slate-800 hover:text-indigo-500 dark:text-dark-text dark:hover:text-dark-accent cursor-pointer">
                      {a.filename}
                    </button>
                  )}
                  <div className="truncate text-[10px] text-slate-400 dark:text-dark-text3">
                    {info.isExternal ? "Link" : formatFileSize(a.file_size)} · {a.uploaded_by_name} · {formatDate(a.uploaded_at)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                  <button
                    onClick={() => { if (canReadNow()) { if (info.isExternal) window.open(info.href, "_blank"); else void handleDownload(a); } }}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-dark-text"
                    title={info.isExternal ? "Open link" : "Download"}
                  >
                    {info.isExternal ? <ExternalLink size={13} /> : <Download size={13} />}
                  </button>
                  {canDelete(a) && (
                    <button
                      onClick={() => handleDelete(a)}
                      className="rounded-md p-1.5 text-slate-400 hover:bg-red-500/10 hover:text-red-400"
                      title="Delete"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default function WorkOrderAssetPanels({ workOrderId, attachments, isAdmin, isCreator, allowEmployeeUpload, canUpload = true, canDeleteAttachments = true, onReload }: WorkOrderAssetPanelsProps) {
  const currentUserId = (() => {
    try {
      return (JSON.parse(localStorage.getItem("tdo_user") || "null") as { id?: number } | null)?.id ?? null;
    } catch {
      return null;
    }
  })();
  const [preview, setPreview] = useState<{ workOrderId: number; attachmentId: number } | null>(null);
  const previewAsset = preview?.workOrderId === workOrderId
    ? attachments.find(asset => asset.id === preview.attachmentId) : undefined;
  useEffect(() => { if (preview && !previewAsset) setPreview(null); }, [preview, previewAsset]);

  const assigned = attachments.filter(a => (a.category || "assigned") === "assigned");
  const employee = attachments.filter(a => (a.category || "assigned") === "employee");

  const canUploadAssigned = canUpload && (isAdmin || isCreator);
  const canUploadEmployee = canUpload && allowEmployeeUpload;
  const canDelete = (a: AttachmentOut) => canDeleteAttachments && (isAdmin || isCreator || (a.category === "employee" && a.uploaded_by === currentUserId));

  return (
    <section className="wo-section-anim space-y-3">
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-white/10 pb-1.5">
        <h3 className="wo-section-head text-[11px] font-bold text-teal-700 dark:text-teal-200/90 uppercase tracking-[0.14em] flex items-center gap-2 cursor-default">
          <span className="inline-block h-1 w-1 rounded-full bg-teal-400 shadow-[0_0_6px_currentColor]" />
          Assets
          <span className="text-[9px] font-mono text-teal-300/70 normal-case tracking-normal ml-0.5">
            ({attachments.length})
          </span>
        </h3>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row">
        <Panel
          category="assigned"
          items={assigned}
          workOrderId={workOrderId}
          canUpload={canUploadAssigned}
          canDelete={canDelete}
          onReload={onReload}
          onPreview={asset => setPreview({ workOrderId, attachmentId: asset.id })}
        />
        <Panel
          category="employee"
          items={employee}
          workOrderId={workOrderId}
          canUpload={canUploadEmployee}
          canDelete={canDelete}
          onReload={onReload}
          onPreview={asset => setPreview({ workOrderId, attachmentId: asset.id })}
        />
      </div>

      {previewAsset && <PreviewLightbox url={fileUrl(previewAsset.file_path)} filename={previewAsset.filename} isVideo={attachmentPreviewInfo(previewAsset).kind === "video"} onClose={() => setPreview(null)} />}
    </section>
  );
}
