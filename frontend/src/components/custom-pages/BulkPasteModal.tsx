import React, { useMemo, useState } from "react";
import { ClipboardPaste, Save, X } from "lucide-react";
import { api } from "../../lib/api";

type Column = { name: string; required: boolean };

function parseDelimited(text: string): string[][] {
  const delimiter = text.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      row.push(cell.trim()); cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(value => value.length > 0)) rows.push(row);
      row = []; cell = "";
    } else cell += char;
  }
  row.push(cell.trim());
  if (row.some(value => value.length > 0)) rows.push(row);
  return rows;
}

export function BulkPasteModal({ pageId, columns, onClose, onSaved }: { pageId: string; columns: Column[]; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState("");
  const [firstRowHeaders, setFirstRowHeaders] = useState(true);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const parsed = useMemo(() => parseDelimited(text), [text]);
  const sourceHeaders = useMemo(() => {
    const width = Math.max(0, ...parsed.map(row => row.length));
    return Array.from({ length: width }, (_, index) => firstRowHeaders ? (parsed[0]?.[index] || `Column ${index + 1}`) : `Column ${index + 1}`);
  }, [parsed, firstRowHeaders]);
  const effectiveMapping = useMemo(() => Object.fromEntries(columns.map((column, targetIndex) => {
    const exact = sourceHeaders.find(header => header.trim().toLowerCase() === column.name.trim().toLowerCase());
    return [column.name, mapping[column.name] ?? exact ?? sourceHeaders[targetIndex] ?? ""];
  })), [columns, sourceHeaders, mapping]);
  const dataRows = firstRowHeaders ? parsed.slice(1) : parsed;

  const save = async () => {
    const sourceIndex = Object.fromEntries(sourceHeaders.map((header, index) => [header, index]));
    const requiredMissing = columns.find(column => column.required && !effectiveMapping[column.name]);
    if (requiredMissing) { setError(`Map the required column “${requiredMissing.name}”.`); return; }
    const rows = dataRows.map(row => ({ values: Object.fromEntries(columns.map(column => [column.name, row[sourceIndex[effectiveMapping[column.name]]] || ""])) }))
      .filter(item => Object.values(item.values).some(Boolean));
    if (!rows.length) { setError("Paste at least one data row."); return; }
    if (rows.length > 10000) { setError("Paste up to 10,000 rows at a time."); return; }
    setSaving(true); setError("");
    try {
      for (let index = 0; index < rows.length; index += 1000) {
        await api.customPages.saveRowsBulk(pageId, rows.slice(index, index + 1000));
      }
      onSaved();
    } catch (requestError: any) {
      setError(requestError?.message || "Could not save the pasted rows.");
    } finally { setSaving(false); }
  };

  return <>
    <div className="fixed inset-y-0 z-[90] bg-slate-950/65 backdrop-blur-sm" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} />
    <div className="fixed inset-y-0 z-[91] flex items-center justify-center p-6" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}>
      <div className="flex max-h-[calc(100vh-48px)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
        <div className="flex items-center justify-between border-b border-dark-border px-5 py-4"><div><div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Fast data entry</div><h2 className="mt-1 flex items-center gap-2 text-xs font-bold"><ClipboardPaste size={15} className="text-indigo-400" />Paste rows from Excel or Google Sheets</h2></div><button type="button" disabled={saving} onClick={onClose} className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3"><X size={18} /></button></div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-3 text-[11px] text-dark-text2">Select cells in Excel or Google Sheets, copy them, then paste below. You can map the columns before saving.</div>
          {error && <div className="rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-400">{error}</div>}
          <textarea autoFocus value={text} onChange={event => { setText(event.target.value); setMapping({}); setError(""); }} placeholder={columns.map(column => column.name).join("\t") + "\n" + columns.map(() => "Paste value").join("\t")} className="input-field min-h-44 w-full resize-y whitespace-pre font-mono text-xs" />
          <label className="flex items-center gap-2 text-xs text-dark-text2"><input type="checkbox" checked={firstRowHeaders} onChange={event => { setFirstRowHeaders(event.target.checked); setMapping({}); }} className="accent-indigo-500" />First pasted row contains column names</label>
          {sourceHeaders.length > 0 && <div><div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Match pasted columns</div><div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">{columns.map(column => <label key={column.name}><span className="mb-1 block truncate text-[10px] text-dark-text3">{column.name}{column.required && <span className="text-red-400"> *</span>}</span><select value={effectiveMapping[column.name]} onChange={event => setMapping(current => ({ ...current, [column.name]: event.target.value }))} className="input-field h-9 w-full"><option value="">Leave empty</option>{sourceHeaders.map((header, index) => <option key={`${header}-${index}`} value={header}>{header}</option>)}</select></label>)}</div></div>}
          {dataRows.length > 0 && <div className="text-[11px] text-dark-text3">Ready to add <span className="font-semibold text-dark-text">{dataRows.length.toLocaleString()} row{dataRows.length === 1 ? "" : "s"}</span>. Exact duplicate rows will be skipped.</div>}
        </div>
        <div className="flex justify-end gap-3 border-t border-dark-border px-5 py-4"><button type="button" disabled={saving} onClick={onClose} className="btn-secondary">Cancel</button><button type="button" disabled={saving || !dataRows.length} onClick={() => void save()} className="btn-primary"><Save size={12} />{saving ? "Adding rows..." : `Add ${dataRows.length || ""} Rows`}</button></div>
      </div>
    </div>
  </>;
}
