import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import ProductErrorDetailModal from "../products/ProductErrorDetailModal";
import { NotesBox } from "../task_management/popup/TaskPopup";

export default function OosItemDetailModal({ row, imageUrl, position, total, onPrevious, onNext, onClose, selectedTab, onTabChange, canEdit, canEditEmployeeNotes, canEditManagerNotes, employeeNotes, managerNotes, onNote, flags, canEditFlags, onFlag }: {
  row: Record<string, string>; imageUrl?: string; position: number; total: number;
  onPrevious?: () => void; onNext?: () => void; onClose: () => void; selectedTab: string; onTabChange: (tab: string) => void;
  canEdit: boolean; canEditEmployeeNotes: boolean; canEditManagerNotes: boolean; employeeNotes: string; managerNotes: string;
  onNote: (field: "employeeNotes" | "managerNotes", value: string) => void;
  flags: { confirmed_by_manu: boolean; recount: boolean }; canEditFlags: boolean; onFlag: (field: "confirmed_by_manu" | "recount") => void;
}) {
  const order = row["Order #"] || "-", sku = row.SKU || "-";
  return <ProductErrorDetailModal issueKey={JSON.stringify(["warehouse-oos", order, sku])} title={`${order} - ${sku}`} content="" contextLabel="OOS item" canEdit={canEdit} onClose={onClose}
    layoutKey="warehouse.oos.modalSections.v1" sizeStorageKey="tdo.warehouse.oosDialogSize.v1" selectedTab={selectedTab} onSelectedTabChange={onTabChange}
    navigation={<div className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg"><button type="button" aria-label="Previous OOS item" disabled={!onPrevious} onClick={onPrevious} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronLeft size={16} /></button><span className="min-w-8 border-x border-dark-border px-2 text-center text-[11px] text-dark-text3" title={`${position} of ${total}`}>{position}</span><button type="button" aria-label="Next OOS item" disabled={!onNext} onClick={onNext} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronRight size={16} /></button></div>}
    extraTabs={[{ key: "overview", label: "Overview", icon: null }]} renderExtraTab={tab => tab === "overview" ? <div className="space-y-5">
      <div className="flex flex-wrap items-start gap-4">{imageUrl && <img src={imageUrl} alt={row["Product Title"] || sku} className="h-32 w-24 rounded-lg border border-dark-border object-contain" />}<div className="min-w-0 flex-1"><h3 className="text-base font-semibold">{row["Product Title"] || sku}</h3><p className="mt-1 text-xs text-dark-text3">{row["Variant (Color / Size)"]}</p><div className="mt-3 flex flex-wrap gap-2">{["Product Page", "Admin Link"].map(key => /^https?:\/\//i.test(row[key] || "") ? <a key={key} href={row[key]} target="_blank" rel="noreferrer" className="btn-secondary inline-flex items-center gap-1 text-xs">{key}<ExternalLink size={12} /></a> : null)}</div></div></div>
      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Object.entries(row).filter(([key, value]) => value && !["image_url", "Product Page", "Admin Link"].includes(key) && !/^https?:\/\//i.test(value)).map(([key, value]) => <div key={key} className="min-w-0 rounded-lg border border-dark-border p-3"><dt className="text-[10px] font-semibold text-dark-text3">{key}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-xs">{value}</dd></div>)}</dl>
      <div className="flex flex-wrap gap-5 border-y border-dark-border py-4"><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={flags.confirmed_by_manu} disabled={!canEditFlags} onChange={() => onFlag("confirmed_by_manu")} />Confirmed by Manu</label><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={flags.recount} disabled={!canEditFlags} onChange={() => onFlag("recount")} />Recount</label></div>
      <NotesBox value={employeeNotes} disabled={!canEditEmployeeNotes} label="Employee notes" title="Employee Notes" onSave={async text => { if (!canEditEmployeeNotes) return false; onNote("employeeNotes", text); return true; }} />
      <NotesBox value={managerNotes} disabled={!canEditManagerNotes} label="Manager notes" title="Manager Notes" onSave={async text => { if (!canEditManagerNotes) return false; onNote("managerNotes", text); return true; }} />
    </div> : null} />;
}
