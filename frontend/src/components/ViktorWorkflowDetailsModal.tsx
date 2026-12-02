import { PopupHeader } from "./ui/PopupHeader";
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, FileText, Image as ImageIcon, Info, Link as LinkIcon, Paperclip, Play, RefreshCw, RotateCcw, Sliders, Sparkles, Trash2, Upload, X } from "lucide-react";

import { api } from "../lib/api";
import type { WorkflowItem } from "../pages/ViktorLogsPage";
import ViktorWorkflowExecution from "./viktor/ViktorWorkflowExecution";

import type { WorkflowExecution, WorkflowOutput } from "./viktor/workflowExecution";
import { RESIZE_HANDLES, useResizableDialog } from "./customer-master/useResizableDialog";
import InputSaveStatus from "./viktor/InputSaveStatus";
import type { InputSaveState } from "./viktor/inputSaveQueue";

export type ViktorWorkflowTab = "info" | "images" | "workflow";

type ExampleImage = { url: string; filename: string; mime_type: string; byte_size: number; updated_at: string; updated_by: string };
type InputAttachment = { filename: string; url: string; mime_type: string; byte_size: number };

interface Props {
  item: WorkflowItem;
  inputValue: string;


  running: boolean;
  canEdit: boolean;
  categoryIcon: React.ReactNode;
  renderContent: (content: string) => React.ReactNode;
  onInputChange: (value: string) => void;
  onInputAppend: (value: string) => void;
  onRun: () => Promise<void>;
  onClose: () => void;
  initialTab?: ViktorWorkflowTab;
  onComplete: (sheetRow: number, options?: { signal?: AbortSignal }) => Promise<WorkflowOutput>;
  onSettled: () => void;
  execution?: WorkflowExecution;
  inputSaveState?: InputSaveState;
  onRetryInput: () => void;
}

export default function ViktorWorkflowDetailsModal({ item, inputValue, running, canEdit, categoryIcon, renderContent, onInputChange, onInputAppend, onRun, onClose, initialTab = "info", execution, onComplete, onSettled, inputSaveState, onRetryInput }: Props) {

  const [tab, setTab] = useState<ViktorWorkflowTab>(initialTab);
  const dialog = useResizableDialog(true, "tdo.viktor.workflow.dialogSize.v1");
  const titleId = useId();
  const [image, setImage] = useState<ExampleImage | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imagePreviewOpen, setImagePreviewOpen] = useState(false);
  const [inputAttachments, setInputAttachments] = useState<InputAttachment[]>([]);
  const [inputFilesBusy, setInputFilesBusy] = useState(false);
  const [inputFilesError, setInputFilesError] = useState<string | null>(null);
  const uploadingFiles = useRef(false);
  const refreshOutput = useCallback((options?: { signal?: AbortSignal }) => onComplete(item.sheetRow, options), [item.sheetRow, onComplete]);

  useEffect(() => { setTab(initialTab); }, [initialTab]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("tdo:dialog-open"));
    window.dispatchEvent(new CustomEvent("collapseToolPanel"));
    return () => { window.dispatchEvent(new CustomEvent("tdo:dialog-close")); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setImageBusy(true);
    setImageError(null);
    api.templateSheet.getWorkflowExample(item.sheetRow)
      .then((result) => { if (!cancelled) setImage(result.image); })
      .catch((error: any) => { if (!cancelled) setImageError(error?.message || "Unable to load the example image."); })
      .finally(() => { if (!cancelled) setImageBusy(false); });
    return () => { cancelled = true; };
  }, [item.sheetRow]);

  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") imagePreviewOpen ? setImagePreviewOpen(false) : onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [imagePreviewOpen, onClose]);

  const uploadImage = async (file?: File) => {
    if (!file) return;
    try {
      setImageBusy(true); setImageError(null);
      setImage((await api.templateSheet.uploadWorkflowExample(item.sheetRow, file)).image);
    } catch (error: any) { setImageError(error?.message || "Unable to upload the image."); }
    finally { setImageBusy(false); }
  };

  const deleteImage = async () => {
    if (!image || !window.confirm("Remove this example output image?")) return;
    try {
      setImageBusy(true); setImageError(null);
      await api.templateSheet.deleteWorkflowExample(item.sheetRow);
      setImage(null);
    } catch (error: any) { setImageError(error?.message || "Unable to remove the image."); }
    finally { setImageBusy(false); }
  };

  const uploadInputFiles = async (files: FileList | null) => {
    if (!files?.length || !canEdit || running || uploadingFiles.current) return;
    uploadingFiles.current = true;
    try {
      setInputFilesBusy(true);
      setInputFilesError(null);
      for (const file of Array.from(files)) {
        const uploaded = (await api.templateSheet.uploadWorkflowInputFile(item.sheetRow, file)).file;
        const url = new URL(uploaded.url, window.location.origin).href;
        onInputAppend(url);
        setInputAttachments(current => [...current, { ...uploaded, url }]);
      }
    } catch (error: any) {
      setInputFilesError(error?.message || "Unable to upload the selected file.");
    } finally {
      uploadingFiles.current = false;
      setInputFilesBusy(false);
    }
  };
  const tabs = [["info", Info, "Info"], ["images", ImageIcon, "Images"], ["workflow", Sliders, "Workflow"]] as const;


  const railOffsets = { left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" };

  return createPortal(
    <>
    <div className="tdo-dialog-scrim fixed inset-y-0 z-[90] bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-lg backdrop-saturate-150 transition-[left,right] duration-200 ease-out" style={railOffsets} aria-hidden="true" />
    <div className="fixed inset-y-0 z-[91] flex items-center justify-center p-2 sm:p-3 transition-[left,right] duration-200 ease-out" style={railOffsets} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog.ref} role="dialog" aria-modal="true" aria-labelledby={titleId} className={`tdo-dialog-panel relative min-w-0 bg-white dark:bg-dark-bg2 border border-white/70 dark:border-dark-border rounded-2xl shadow-[0_30px_90px_rgba(15,23,42,0.28)] flex flex-col overflow-hidden ${dialog.resizing ? "" : "transition-[width,height] duration-150 ease-out"}`} style={{ width: dialog.size.w, height: dialog.size.h, maxWidth: "100%", maxHeight: "100%" }}>
        {imagePreviewOpen && image && <div className="absolute inset-0 z-[80] bg-slate-950/90 backdrop-blur-sm p-4 sm:p-8 flex items-center justify-center" onMouseDown={() => setImagePreviewOpen(false)}><button type="button" aria-label="Close image preview" onClick={() => setImagePreviewOpen(false)} className="absolute right-4 top-4 w-10 h-10 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center"><X className="w-5 h-5" /></button><img src={image.url} alt={`Full-size example output for ${item.task}`} className="max-w-full max-h-full object-contain shadow-2xl" onMouseDown={(event) => event.stopPropagation()} /></div>}
        {RESIZE_HANDLES.map(handle => <div key={handle.dir} onPointerDown={event => dialog.start(event, handle.dir)} className={`absolute z-50 ${handle.className}`} style={{ touchAction: "none" }} aria-hidden="true" />)}

        <PopupHeader review={{ kind: "workflow_details", label: "Workflow details" }} crumbs="Workflow details" kind={<span className="tm-pillbtn">{categoryIcon}{item.category}</span>}
          title={<h2 id={titleId} className="tm-ttl">{item.task}</h2>}
          status={<span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-600">{item.status || "Ready"}</span>}
          actions={<>{dialog.customized && (
              <button type="button" onClick={dialog.reset} title="Reset popup size" aria-label="Reset popup size" className="w-9 h-9 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-dark-bg3 hover:text-slate-900 dark:hover:text-white flex items-center justify-center focus-visible:ring-2 focus-visible:ring-indigo-500">
                <RotateCcw className="w-4 h-4" />
              </button>
            )}
            <button type="button" onClick={onClose} title="Close (Esc)" aria-label="Close workflow details" className="w-9 h-9 rounded-xl border border-slate-200 dark:border-dark-border bg-white/80 dark:bg-dark-bg3 text-slate-500 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 flex items-center justify-center transition-colors"><X className="w-4 h-4" /></button>
          </>} />

        <div className="flex-1 min-h-0 flex flex-col">
        <nav className="shrink-0 px-3 py-2 border-b border-slate-200 dark:border-dark-border bg-slate-50/80 dark:bg-dark-bg3/40 flex gap-1.5 overflow-x-auto" role="tablist">
          {tabs.map(([key, Icon, label]) => <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={`relative inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${tab === key ? "bg-white dark:bg-dark-bg2 text-violet-700 dark:text-violet-300 shadow-sm ring-1 ring-slate-200/80 dark:ring-dark-border" : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-white/70 dark:hover:bg-dark-bg3"}`}><span className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all ${tab === key ? "bg-violet-600 text-slate-950 shadow-md shadow-violet-500/30" : "bg-slate-200/70 dark:bg-slate-700/60 text-slate-500 dark:text-slate-300"}`}><Icon className="w-4 h-4" strokeWidth={2.3} /></span>{label}{key === "workflow" && (item.outputReport || item.resultLink) && <span className="w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-emerald-100" />}</button>)}
        </nav>

        <main className="flex-1 min-w-0 min-h-0 overflow-y-auto p-3 sm:p-4 lg:p-5 bg-white dark:bg-dark-bg2">
          {tab === "info" && (
            <div className="max-w-6xl mx-auto rounded-2xl border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg2 p-4 shadow-sm">
              <div className="flex items-center gap-3 pb-3">
                <div className="w-10 h-10 rounded-xl bg-violet-600 text-slate-950 flex items-center justify-center shadow-lg shadow-violet-500/35 shrink-0"><Sparkles className="w-5 h-5" strokeWidth={2.3} /></div>
                <div><h3 className="text-base font-extrabold text-slate-900 dark:text-white">Workflow overview</h3><p className="mt-0.5 text-xs text-slate-500">Review the purpose and required information before running this workflow.</p></div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-900/60 bg-gradient-to-r from-indigo-50/90 to-blue-50/60 dark:from-indigo-950/20 dark:to-blue-950/10 px-4 py-3.5 flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-indigo-100 dark:bg-indigo-900/50 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0"><Info className="w-4 h-4" /></div>
                  <div><div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">What it does</div><p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">{item.whatItDoes || "No description has been added."}</p></div>
                </div>
                <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/60 bg-gradient-to-r from-emerald-50/90 to-teal-50/60 dark:from-emerald-950/20 dark:to-teal-950/10 px-4 py-3.5 flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-emerald-100 dark:bg-emerald-900/50 text-emerald-600 dark:text-emerald-300 flex items-center justify-center shrink-0"><CheckCircle2 className="w-4 h-4" /></div>
                  <div><div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">Requirements</div><p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">{item.requirements || "No special requirements."}</p></div>
                </div>
              </div>

              <div className="mt-3 rounded-xl border border-slate-200 dark:border-dark-border bg-gradient-to-r from-slate-50 to-blue-50/40 dark:from-dark-bg3/60 dark:to-blue-950/10 px-4 py-3 flex items-start gap-3">
                <div className="w-8 h-8 rounded-lg bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-300 flex items-center justify-center shrink-0"><FileText className="w-4 h-4" /></div>
                <div><div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">Useful tips</div><p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">Provide complete and valid information for the most accurate result. Review the requirements before continuing to the Workflow tab.</p></div>
              </div>
            </div>
          )}

          {tab === "images" && (
            <div className="w-full h-full min-h-0 flex flex-col gap-3">
              <section className="rounded-2xl border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg2 px-4 py-3 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-4">
                  <div className="w-10 h-10 rounded-xl bg-violet-600 text-slate-950 flex items-center justify-center shadow-lg shadow-violet-500/35 shrink-0"><ImageIcon className="w-5 h-5" strokeWidth={2.3} /></div>
                  <div><h3 className="text-base font-extrabold text-slate-900 dark:text-white">Example output</h3><p className="mt-0.5 text-xs text-slate-500">A visual reference for a successful result.</p></div>
                </div>
                {canEdit && <div className="sm:text-right"><div className="flex items-center gap-2 sm:justify-end"><label className={`min-w-[132px] px-3 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300 hover:bg-indigo-100 text-[11px] font-bold inline-flex items-center justify-center gap-2 cursor-pointer ${imageBusy ? "opacity-50 pointer-events-none" : ""}`}><Upload className="w-3.5 h-3.5" />{image ? "Replace image" : "Upload image"}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(event) => { void uploadImage(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>{image && <button title="Remove image" onClick={() => void deleteImage()} disabled={imageBusy} className="w-8 h-8 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50 flex items-center justify-center"><Trash2 className="w-4 h-4" /></button>}</div><p className="mt-1 text-[9px] text-slate-400">PNG, JPG, WebP or GIF (max 8 MB)</p></div>}
              </section>

              {imageError && <div className="rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-950/20 px-4 py-2.5 text-xs text-rose-600">{imageError}</div>}

              <section className={`flex-1 min-h-[180px] rounded-xl border-2 border-dashed border-slate-200 dark:border-dark-border bg-slate-50/35 dark:bg-dark-bg3/20 flex items-center justify-center overflow-hidden ${image ? "p-2" : "p-3"}`}>
                {imageBusy ? <div className="text-center"><RefreshCw className="w-7 h-7 mx-auto text-indigo-500" /><p className="mt-3 text-xs font-semibold text-slate-500">{image ? "Updating image…" : "Uploading image…"}</p></div> : image ? <div className="w-full h-full min-h-0 flex flex-col"><button type="button" title="Click to preview full size" onClick={() => setImagePreviewOpen(true)} className="group relative flex-1 min-h-0 w-full overflow-hidden cursor-zoom-in bg-white dark:bg-dark-bg2"><img src={image.url} alt={`Example output for ${item.task}`} className="absolute inset-0 block w-full h-full object-contain object-center origin-top scale-[2.2] transition-transform duration-200 group-hover:scale-[2.25]" /><span className="absolute right-3 bottom-3 rounded-lg bg-violet-600/95 px-3 py-1.5 text-[10px] font-bold text-white shadow-lg shadow-violet-500/25 opacity-0 group-hover:opacity-100 transition-opacity">Click to preview</span></button><div className="pt-3 mt-3 border-t border-slate-200 dark:border-dark-border flex flex-wrap justify-between gap-2 text-[10px] text-slate-500"><span className="font-semibold">{image.filename}</span><span>Updated by {image.updated_by} · {new Date(image.updated_at).toLocaleString()}</span></div></div> : <div className="text-center max-w-sm"><ImageIcon className="w-10 h-10 mx-auto text-slate-400" /><h4 className="mt-3 text-sm font-extrabold text-slate-700 dark:text-slate-200">No example image yet</h4><p className="mt-1.5 text-xs text-slate-500">An editor can upload a PNG, JPG, WebP, or GIF up to 8 MB.</p>{canEdit && <label className="mt-4 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"><Upload className="w-4 h-4" />Upload image<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(event) => { void uploadImage(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>}</div>}
              </section>
            </div>
          )}

          <div className={tab === "workflow" ? "grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-4 items-start" : "hidden"}>

              <div className="space-y-3">
              <section className="rounded-2xl border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg2 p-5 shadow-sm">
                <div className="flex items-center gap-3 mb-3">
                  <div className="w-10 h-10 rounded-xl bg-violet-600 text-slate-950 flex items-center justify-center shadow-lg shadow-violet-500/35 shrink-0"><Sliders className="w-5 h-5" strokeWidth={2.3} /></div>
                  <div><h3 className="text-base font-extrabold text-slate-900 dark:text-white">Provide workflow input</h3><p className="mt-0.5 text-xs text-slate-500">Enter the information Viktor needs to complete this workflow.</p></div>
                </div>
                <div className="rounded-xl border border-amber-200/80 dark:border-amber-900/60 bg-gradient-to-r from-amber-50 to-yellow-50/60 dark:from-amber-950/20 dark:to-yellow-950/10 px-4 py-3 flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-600 dark:text-amber-300 flex items-center justify-center shrink-0"><Info className="w-4 h-4" /></div>
                  <div><div className="text-[10px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">Required information</div><p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">{item.requirements || "Enter the input requested for this workflow."}</p></div>
                </div>
                <div className="mt-3 rounded-xl border border-blue-200/80 dark:border-blue-900/60 bg-gradient-to-r from-blue-50 to-indigo-50/60 dark:from-blue-950/20 dark:to-indigo-950/10 px-4 py-3 flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-blue-100 dark:bg-blue-900/50 text-blue-600 dark:text-blue-300 flex items-center justify-center shrink-0"><FileText className="w-4 h-4" /></div>
                  <div><div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">Example input</div><p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">Use the format described above and include complete IDs, links, or email addresses.</p></div>
                </div>
              </section>

              <section className="rounded-2xl border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg2 p-5 shadow-sm flex flex-col">
                <label htmlFor={`${titleId}-input`} className="text-xs font-extrabold text-slate-800 dark:text-slate-100">Input</label>
                <textarea id={`${titleId}-input`} disabled={!canEdit || running || inputFilesBusy} rows={4} maxLength={5000} value={inputValue} onChange={(event) => onInputChange(event.target.value)} placeholder="Enter links, IDs, instructions, or other required information…" className="mt-2 w-full min-h-[96px] max-h-[150px] px-4 py-3 rounded-xl border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg3 text-sm leading-6 text-slate-700 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 resize-y" />
                <div className="mt-2 flex items-start justify-between gap-4 text-[10px] text-slate-400"><span className="inline-flex items-center gap-1"><LinkIcon className="w-3 h-3" />Paste URLs directly or attach files below.</span><span className="shrink-0">{inputValue.length}/5000</span></div>
                <div className="mt-auto pt-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2"><label className={`px-3 py-1.5 rounded-lg border border-dashed border-indigo-300 dark:border-indigo-800 text-[11px] font-bold text-indigo-600 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 inline-flex items-center gap-1.5 cursor-pointer ${inputFilesBusy || running || !canEdit ? "opacity-50 pointer-events-none" : ""}`}><Paperclip className="w-3.5 h-3.5" />{inputFilesBusy ? "Uploading…" : "Attach files"}<input type="file" multiple accept=".csv,.xlsx,image/png,image/jpeg,image/webp,image/gif" className="hidden" disabled={inputFilesBusy || running || !canEdit} onChange={(event) => { void uploadInputFiles(event.target.files); event.currentTarget.value = ""; }} /></label><span className="text-[9px] text-slate-400">CSV, XLSX or images · 15 MB each</span></div>
                  <button disabled={running || inputFilesBusy || !canEdit} onClick={() => void onRun()} className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm shadow-indigo-500/20" aria-busy={running}>{<Play className="w-3.5 h-3.5" />}{running ? "Running…" : "Run workflow"}</button>
                </div>
                <InputSaveStatus state={inputSaveState?.value === inputValue ? inputSaveState : undefined} onRetry={canEdit && !running ? onRetryInput : undefined} />
                {inputFilesError && <div className="mt-2 text-[10px] font-semibold text-rose-600">{inputFilesError}</div>}
                {inputAttachments.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{inputAttachments.map((file) => <a key={file.url} href={file.url} target="_blank" rel="noreferrer" className="max-w-[220px] px-2.5 py-1 rounded-md bg-slate-100 dark:bg-dark-bg3 text-[10px] font-semibold text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5"><FileText className="w-3 h-3 shrink-0 text-indigo-500" /><span className="truncate">{file.filename}</span></a>)}</div>}
              </section>
              </div>
              <div className="min-w-0">
                <ViktorWorkflowExecution
                  key={execution?.id ?? 0}
                  dashboardRow={item.sheetRow}
                  requestInput={inputValue || item.inputValue}
                  execution={execution}
                  savedOutput={{ report: item.outputReport, result: item.resultLink }}
                  renderContent={renderContent}
                  onComplete={refreshOutput}
                  onSettled={onSettled}
                />
              </div>
            </div>
        </main>
        </div>

        <footer className="px-5 py-2.5 border-t border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg2 flex items-center justify-end shrink-0"><div className="flex gap-2"><button onClick={onClose} className="px-4 py-2 border border-slate-200 dark:border-dark-border rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-dark-bg3">Close</button>{tab !== "workflow" && <button onClick={() => setTab("workflow")} className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm"><Play className="w-3.5 h-3.5" />Go to Workflow</button>}</div></footer>
      </div>
    </div>
    </>,
    document.body,
  );
}

