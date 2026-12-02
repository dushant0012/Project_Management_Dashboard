import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Info, Plus } from "lucide-react";
import ProductErrorDetailModal from "../products/ProductErrorDetailModal";

export default function ReturnsDetailModal({ id, title, rows, rowId, headers, canEdit, onClose, onNavigate, tools, details }: {
  id: string; title: string; rows: Record<string, string>[]; rowId: string; headers: string[]; canEdit: boolean;
  onClose: () => void; onNavigate: (row: Record<string, string>) => void; tools?: ReactNode; details?: ReactNode;
}) {
  const [tab, setTab] = useState("info");
  const index = rows.findIndex(row => row._row_id === rowId);
  const row = rows[index];
  const info = <div className="space-y-4">
    <section className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
      <div className="border-b border-dark-border bg-dark-bg3/40 px-4 py-2.5 text-xs font-semibold">Return details</div>
      <dl className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">{headers.map(header => <div key={header} className="min-w-0 border-b border-dark-border/60 px-4 py-3">
        <dt className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">{header}</dt>
        <dd className="mt-1 whitespace-pre-wrap break-words text-xs font-medium text-dark-text">{row?.[header] || "-"}</dd>
      </div>)}</dl>
    </section>{details}
  </div>;
  return <ProductErrorDetailModal key={rowId} issueKey={JSON.stringify([id, rowId])} title={title} content="" contextLabel="Returns" canEdit={canEdit} onClose={onClose}
    selectedTab={tab} onSelectedTabChange={setTab} layoutKey={`${id}.modalSections.v1`} sizeStorageKey="tdo.returns.dialogSize.v1"
    navigation={<div className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg">
      <button type="button" aria-label="Previous return" disabled={index <= 0} onClick={() => onNavigate(rows[index - 1])} className="flex h-full w-8 items-center justify-center hover:bg-dark-bg3 disabled:opacity-30"><ChevronLeft size={16} /></button>
      <span className="border-x border-dark-border px-2 text-xs text-dark-text3">{index >= 0 ? index + 1 : 0} / {rows.length}</span>
      <button type="button" aria-label="Next return" disabled={index < 0 || index >= rows.length - 1} onClick={() => onNavigate(rows[index + 1])} className="flex h-full w-8 items-center justify-center hover:bg-dark-bg3 disabled:opacity-30"><ChevronRight size={16} /></button>
    </div>}
    extraTabs={[{ key: "info", label: "Info", icon: <Info size={14} /> }]}
    trailingTabs={tools ? [{ key: "tools", label: "Add tool", icon: <Plus size={14} /> }] : []}
    renderExtraTab={key => key === "info" ? info : key === "tools" ? tools : null} />;
}
