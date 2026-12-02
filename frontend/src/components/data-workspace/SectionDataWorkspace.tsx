import { PopupHeader } from "../ui/PopupHeader";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Database, X } from "lucide-react";
import { DataWorkspaceHost, type DataWorkspaceColumn } from "./DataWorkspaceHost";
import { resolveSectionWorkspacePreset } from "./workspacePresets";

export type SectionDataWorkspaceProps = {
  sectionKey: string;
  title?: string;
  columns?: DataWorkspaceColumn[];
  mode?: "inline" | "modal";
  view?: "workspace" | "connections";
  triggerLabel?: string;
  trigger?: ReactNode;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  connectionKinds?: Array<"sheet" | "api" | "webhook">;
};

/**
 * Plug-and-play data workspace for any dashboard section.
 *
 * Modal mode needs only `<SectionDataWorkspace sectionKey="my-section" />`.
 * Inline mode can be placed inside an existing section tab. Both modes share
 * the same backend persistence, table, connections and configurable row modal.
 */
export function SectionDataWorkspace({ sectionKey, title, columns, mode = "modal", view = "workspace", triggerLabel = "Data workspace", trigger, className = "", open, onOpenChange, connectionKinds }: SectionDataWorkspaceProps) {
  const preset = resolveSectionWorkspacePreset(sectionKey, { title, columns });
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const workspace = <DataWorkspaceHost workspaceKey={sectionKey} title={preset.title} columns={preset.columns} connectionOnly={view === "connections"} connectionKinds={connectionKinds} />;

  if (mode === "inline") return <div className={`h-full min-h-0 w-full ${className}`}>{workspace}</div>;

  return <>
    {trigger ? <span role="button" tabIndex={0} onClick={() => setOpen(true)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") setOpen(true); }}>{trigger}</span> : <button type="button" onClick={() => setOpen(true)} className={`btn-secondary inline-flex items-center gap-2 ${className}`}><Database size={14} />{triggerLabel}</button>}
    {isOpen && typeof document !== "undefined" && createPortal(<div className="theme-overlay fixed inset-0 z-[10040] flex items-center justify-center p-3 backdrop-blur-sm" onMouseDown={() => setOpen(false)}>
      <div role="dialog" aria-modal="true" aria-label={preset.title} className="flex h-[min(92vh,980px)] w-[min(96vw,1720px)] flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg shadow-2xl" onMouseDown={event => event.stopPropagation()}>
        <PopupHeader crumbs="Data workspace" kind={<span className="tm-pillbtn"><Database size={15} /></span>} title={<h2 className="tm-ttl">{preset.title}</h2>} subtitle="Shared application database workspace" review={{ kind: "data_workspace", label: "Data workspace" }} actions={<button type="button" onClick={() => setOpen(false)} aria-label="Close workspace" className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"><X size={18} /></button>} />
        <div className="min-h-0 flex-1 overflow-hidden p-4">{workspace}</div>
      </div>
    </div>, document.body)}
  </>;
}
