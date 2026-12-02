import { HeaderNameEditor } from "../table/HeaderNameEditor";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { DraggableColorPicker } from "../custom-pages/DraggableColorPicker";
import { colorValueKey, columnColorOptions, resolveColumnColors, type ColumnColors, type ColumnColorPatch } from "../../lib/columnColors";

export default function ProductColumnColorEditor({ label, values, colors, onChange, onClose, headerName, onRenameHeader }: {
  headerName?: string; onRenameHeader?: (name: string) => Promise<void>;
  label: string; values: string[]; colors: ColumnColors;
  onChange: (patch: ColumnColorPatch, value: string | null) => void; onClose: () => void;
}) {
  const [value, setValue] = useState<string | null>(null);
  const [target, setTarget] = useState<"pillColor" | "textColor">("pillColor");
  const options = columnColorOptions([...values, ...Object.keys(colors.valueColors || {}), value]);
  const resolved = value === null ? colors : resolveColumnColors(colors, value);
  const own = value === null ? colors : colors.valueColors?.[colorValueKey(value)];
  useEffect(() => { const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); }; window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close); }, [onClose]);
  return createPortal(<div className="tdo-dialog-scrim fixed inset-0 z-[11050] flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-label={`Colors for ${label}`} onClick={event => event.stopPropagation()} className="max-h-[90vh] w-[340px] overflow-y-auto rounded-xl border border-dark-border bg-dark-bg2 p-4 text-dark-text shadow-2xl">
      <header className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">{label} colors</h2><button type="button" aria-label="Close color settings" onClick={onClose}><X size={16} /></button></header>
      {onRenameHeader && <HeaderNameEditor label={label} headerName={headerName || label} onRenameHeader={onRenameHeader} />}
      <label className="block text-xs">Apply to<select autoFocus aria-label="Color scope" className="input-field my-2 w-full" value={value === null ? "all" : "value"} onChange={event => setValue(event.target.value === "all" ? null : options[0] || "")}><option value="all">All values in this column</option><option value="value">Specific value / status</option></select></label>
      {value !== null && <div className="mb-3"><select aria-label="Value or status to color" className="input-field w-full" value={colorValueKey(value)} onChange={event => setValue(options.find(option => colorValueKey(option) === event.target.value) || "")}><option value="" disabled>Select a value</option>{options.map(option => <option key={colorValueKey(option)} value={colorValueKey(option)}>{option}</option>)}</select><details className="mt-2 text-xs"><summary className="cursor-pointer">Enter another value</summary><input aria-label="Custom value or status" className="input-field mt-2 w-full" value={value} onChange={event => setValue(event.target.value)} /></details></div>}
      <div className="mb-3 flex gap-2">{([['pillColor','Pill background'],['textColor','Text / digits']] as const).map(([key,label]) => <button key={key} type="button" aria-pressed={target === key} onClick={() => setTarget(key)} className={`rounded border px-2 py-1 text-xs ${target === key ? 'border-indigo-500 text-indigo-500' : 'border-dark-border'}`}>{label}</button>)}</div>
      <DraggableColorPicker value={resolved?.[target] || (target === "pillColor" ? "#059669" : "#FFFFFF")} onChange={color => onChange({ [target]: color }, value)} />
      <footer className="mt-3 flex justify-between gap-2">{own?.[target] && <button type="button" onClick={() => onChange({ [target]: null }, value)} className="text-xs text-rose-500">Reset selected color</button>}<button type="button" onClick={onClose} className="ml-auto rounded bg-indigo-600 px-4 py-2 text-xs text-white">Done</button></footer>
    </section>
  </div>, document.body);
}
