import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FileUp } from "lucide-react";
import {
  fileToBase64, pickDeskApi, PickDeskError,
  type ImportColumnMap, type ImportPreview, type ImportRequest, type ImportResult, type ImportRow, type Section,
} from "../../lib/pickDeskApi";
import { SECTION_META, SECTION_ORDER } from "../../lib/pickDeskModel";
import { BUTTON, BUTTON_PRIMARY, FIELD, MONO, PILL } from "./ui";
import { SAMPLE_SHOPIFY_EXPORT, SAMPLE_SHOPIFY_FILE } from "./sampleShopifyExport";

type Props = {
  mode: "csv" | "paste";
  channels: string[];
  onImported: (result: ImportResult) => void;
  onClose: () => void;
  alternateSource?: ReactNode;
  alternateSourceBusy?: boolean;
};

type Source = { kind: "csv" | "paste"; file_name?: string; content_b64?: string; text?: string };

const MAX_BYTES = 5 * 1024 * 1024;
const MAP_FIELDS: { key: string; label: string }[] = [
  { key: "sku", label: "SKU" }, { key: "order", label: "Order #" }, { key: "channel", label: "Channel" },
  { key: "rack", label: "Rack" }, { key: "qty", label: "Qty" }, { key: "notes", label: "Notes" },
];
const HINTS: { section: Section; text: string }[] = [
  { section: "wholesale", text: "Channel is WHOLESALE, FGO or Faire" },
  { section: "sale", text: "SKU starts with # (#GL2242X#12806…). Rack is the number after the second #" },
  { section: "warehouse", text: "Style starts with a number (1447-…). Rack fills from earlier picks of that style" },
  { section: "pickup", text: "Style starts with letters (MQ, CB, AD…). Grouped by vendor code" },
];
const LABEL = "mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3";
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const RESULT_NOTE: Record<ImportRow["result"], string> = {
  add: "", duplicate: "Duplicate, skipped", no_sku: "No SKU, skipped", invalid: "Cannot read", fulfilled: "Already fulfilled, skipped", finished: "Already done, skipped",
};

/** CSV file and Paste rows. The server previews and imports with the same rules module; nothing is saved until Add. */
export default function ImportPanel({ mode, channels, onImported, onClose, alternateSource, alternateSourceBusy = false }: Props) {
  const [source, setSource] = useState<Source | null>(null);
  const [pasted, setPasted] = useState("");
  const [columnMap, setColumnMap] = useState<ImportColumnMap | null>(null);
  const [defaultChannel, setDefaultChannel] = useState("SHOPIFY");
  const [force, setForce] = useState<Section | "">("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [nonce, setNonce] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);

  const active: Source | null = mode === "paste" ? (pasted.trim() ? { kind: "paste", text: pasted } : null) : source;
  const request = useMemo((): ImportRequest | null => active && ({
    ...active, column_map: columnMap, default_channel: defaultChannel.trim() || "SHOPIFY", force_section: force || null,
  }), [active?.kind, active?.file_name, active?.content_b64, active?.text, columnMap, defaultChannel, force]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!request) { setPreview(null); setLoading(false); return; }
    const ctrl = new AbortController();
    setLoading(true);
    const t = window.setTimeout(() => {
      pickDeskApi.previewImport(request, ctrl.signal)
        .then(p => { setPreview(p); setError(null); })
        .catch(e => { if ((e as Error).name !== "AbortError") { setPreview(null); setError((e as Error).message); } })
        .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    }, 250);
    return () => { ctrl.abort(); window.clearTimeout(t); };
  }, [request, nonce]);

  async function chooseFile(file: File | undefined) {
    if (!file || fileControlsDisabled) return;
    if (!/\.(csv|tsv|txt)$/i.test(file.name)) { setError("Use a .csv, .tsv or .txt file."); return; }
    if (file.size > MAX_BYTES) { setError("The file is over 5 MB. Split it and import the parts."); return; }
    setReadingFile(true);
    try {
      const content_b64 = await fileToBase64(file);
      setColumnMap(null); setError(null);
      setSource({ kind: "csv", file_name: file.name, content_b64 });
    } catch (e) { setError((e as Error).message); }
    finally { setReadingFile(false); }
  }
  const trySample = () => { setColumnMap(null); setError(null); setSource({ kind: "csv", file_name: SAMPLE_SHOPIFY_FILE, text: SAMPLE_SHOPIFY_EXPORT }); };

  function setMapping(field: string, value: string) {
    if (!preview) return;
    const [first, ...rest] = preview.column_map.blocks;
    const next = { ...(first || {}) };
    if (value === "") delete next[field]; else next[field] = Number(value);
    setColumnMap({ blocks: [next, ...rest] });
  }

  async function add() {
    if (!preview || !request) return;
    setBusy(true); setError(null);
    const c = preview.counts;
    try {
      const out = await pickDeskApi.commitImport({
        ...request, column_map: preview.column_map,
        expected: { added: c.added, duplicates: c.duplicates, no_sku: c.no_sku, invalid: c.invalid, sections: c.sections },
      });
      onImported(out);
      onClose();
    } catch (e) {
      const err = e as PickDeskError;
      if (err.code === "preview_mismatch") {
        const was = err.body.preview, now = err.body.server;
        setError(`The board changed since the preview. You saw ${plural(was.added, "new line")}; it now reads ${plural(now.added, "new line")} and ${plural(now.duplicates, "duplicate")}. Nothing was added. The preview has been refreshed.`);
        setNonce(n => n + 1);
      } else setError(err.message);
    } finally { setBusy(false); }
  }

  const counts = preview?.counts;
  const multi = (preview?.blocks_found ?? 1) > 1;
  const block0 = preview?.column_map.blocks[0] || {};
  const headerName = (i: number) => preview?.has_header && preview.headers[i] ? preview.headers[i] : `Column ${i + 1}`;
  const skipped = counts ? counts.duplicates + counts.no_sku + counts.invalid + counts.fulfilled + counts.finished : 0;
  const fileControlsDisabled = alternateSourceBusy || readingFile || busy;

  return <>
    <div className="space-y-3 px-5 py-4">
      {mode === "csv" && (!preview && !loading && !source
        ? <div onDragOver={e => { e.preventDefault(); if (!fileControlsDisabled) setDragging(true); }} onDragLeave={() => setDragging(false)}
          onDrop={e => { e.preventDefault(); setDragging(false); void chooseFile(e.dataTransfer.files[0]); }}
          className={`flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center ${dragging ? "border-dark-accent bg-dark-accent/5" : "border-dark-border2"}`}>
          <FileUp size={22} aria-hidden className="text-dark-text3" />
          <p className="text-sm font-bold">Drop a CSV here or choose a file</p>
          <p className="max-w-lg text-xs text-dark-text2">Shopify order export, ShipStation export, or a download of the old sheet. SKU and order columns are found on their own.</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button type="button" disabled={fileControlsDisabled} onClick={() => fileInput.current?.click()} className={BUTTON}>{readingFile ? "Reading file…" : "Choose a file"}</button>
            <button type="button" disabled={fileControlsDisabled} onClick={trySample} className={BUTTON}>Try a sample Shopify export</button>
          </div>
        </div>
        : <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dark-border bg-dark-bg px-3 py-2 text-xs">
          <span className="min-w-0 truncate"><FileUp size={13} aria-hidden className="mr-1.5 inline text-dark-text3" /><strong>{source?.file_name || "File"}</strong></span>
          <div className="flex flex-wrap gap-2">
            {alternateSource && <button type="button" disabled={fileControlsDisabled} onClick={() => { setSource(null); setColumnMap(null); setPreview(null); setError(null); }} className={`${BUTTON} !h-8`}>Clear file</button>}
            <button type="button" disabled={fileControlsDisabled} onClick={() => fileInput.current?.click()} className={`${BUTTON} !h-8`}>Choose another file</button>
          </div>
        </div>)}
      {mode === "csv" && <input ref={fileInput} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" className="sr-only" disabled={fileControlsDisabled} aria-label="Choose a CSV, TSV or TXT file"
        onChange={e => { void chooseFile(e.target.files?.[0]); e.target.value = ""; }} />}
      {mode === "csv" && !source && alternateSource && <fieldset disabled={readingFile} className="min-w-0">{alternateSource}</fieldset>}
      {mode === "paste" && <div>
        <label className={LABEL} htmlFor="pd-paste">Paste rows copied from the sheet</label>
        <textarea id="pd-paste" value={pasted} onChange={e => { setPasted(e.target.value); setColumnMap(null); }} rows={5} spellCheck={false}
          placeholder={"1447-Sage-6\t58\tWHOLESALE\t624YZS2EYX"} className={`${FIELD} h-auto w-full py-2 font-mono`} />
        <p className="mt-1 text-[11px] text-dark-text3">Tab-separated rows, with or without a header row. Columns are found from what is in them.</p>
      </div>}

      {!preview && !loading && !error && <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {HINTS.map(h => <div key={h.section} className="rounded-md border border-dark-border bg-dark-bg p-2.5">
          <span className={`${PILL} ${SECTION_META[h.section].chip}`}>{SECTION_META[h.section].label}</span>
          <p className="mt-1.5 text-[11px] leading-snug text-dark-text2">{h.text}</p>
        </div>)}
      </div>}

      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{error}</p>}
      {loading && !preview && <p role="status" className="text-xs text-dark-text2">Reading the file…</p>}

      {preview && counts && <div className={loading ? "opacity-70 transition-opacity" : ""}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className={`${PILL} border-dark-accent/40 bg-dark-accent/10 text-dark-accent`}>{preview.format_label}</span>
          {multi && <span className="text-[11px] text-dark-text2">{preview.blocks_found} column groups found. Columns are set automatically.</span>}
        </div>
        {preview.message && <p className="mb-2 text-xs text-amber-700 dark:text-amber-300">{preview.message}</p>}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {MAP_FIELDS.map(f => <div key={f.key}><label className={LABEL} htmlFor={`pd-map-${f.key}`}>{f.label}</label>
            <select id={`pd-map-${f.key}`} disabled={multi} value={block0[f.key] ?? ""} onChange={e => setMapping(f.key, e.target.value)} className={`${FIELD} w-full cursor-pointer`}>
              <option value="">{f.key === "channel" ? "Use default" : "None"}</option>
              {Array.from({ length: preview.width }, (_, i) => <option key={i} value={i}>{headerName(i)}</option>)}
            </select></div>)}
          <div><label className={LABEL} htmlFor="pd-default-channel">Channel if missing</label>
            <input id="pd-default-channel" list="pd-import-channels" value={defaultChannel} onChange={e => setDefaultChannel(e.target.value.toUpperCase())} className={`${FIELD} w-full uppercase`} />
            <datalist id="pd-import-channels">{channels.map(c => <option key={c} value={c} />)}</datalist></div>
        </div>
        <div className="mt-3 max-w-xs"><label className={LABEL} htmlFor="pd-force">Put lines in</label>
          <select id="pd-force" value={force} onChange={e => setForce(e.target.value as Section | "")} className={`${FIELD} w-full cursor-pointer`}>
            <option value="">Sort by the rules</option>
            {SECTION_ORDER.map(s => <option key={s} value={s}>{SECTION_META[s].label} only</option>)}
          </select></div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5" aria-label="Where the new lines go">
          {SECTION_ORDER.map(s => <span key={s} className={`${PILL} ${SECTION_META[s].chip}`}>{SECTION_META[s].label} {counts.sections[s]}</span>)}
          {counts.rack_memory > 0 && <span className={`${PILL} border-dark-border2 text-dark-text2`}>{plural(counts.rack_memory, "rack")} from memory</span>}
          {counts.duplicates > 0 && <span className={`${PILL} border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300`}>{plural(counts.duplicates, "duplicate")} skipped</span>}
          {counts.no_sku > 0 && <span className={`${PILL} border-dark-border2 text-dark-text2`}>{counts.no_sku} without a SKU</span>}
          {counts.fulfilled + counts.finished > 0 && <span className={`${PILL} border-dark-border2 text-dark-text2`}>{counts.fulfilled + counts.finished} already fulfilled</span>}
          {counts.invalid > 0 && <span className={`${PILL} border-red-400/40 bg-red-500/10 text-red-700 dark:text-red-300`}>{counts.invalid} cannot be read</span>}
        </div>
        {preview.problems.length > 0 && <ul className="mt-2 space-y-0.5 text-[11px] text-red-700 dark:text-red-300">
          {preview.problems.map(p => <li key={`${p.row}-${p.sku}`}>Row {p.row}{p.sku ? ` (${p.sku})` : ""}: {p.message}</li>)}
        </ul>}

        <div className="mt-3 overflow-x-auto rounded-md border border-dark-border">
          <table className="w-full min-w-[640px] text-xs">
            <caption className="sr-only">Preview of the first {preview.rows.length} rows</caption>
            <thead className="bg-dark-bg3 text-left text-[10px] uppercase tracking-wide text-dark-text3">
              <tr><th className="px-2 py-1.5 font-semibold">Row</th><th className="px-2 py-1.5 font-semibold">SKU</th><th className="px-2 py-1.5 font-semibold">Order #</th>
                <th className="px-2 py-1.5 font-semibold">Channel</th><th className="px-2 py-1.5 font-semibold">Qty</th><th className="px-2 py-1.5 font-semibold">Rack</th>
                <th className="px-2 py-1.5 font-semibold">Goes to</th></tr>
            </thead>
            <tbody>{preview.rows.map(r => {
              const isSkipped = r.result !== "add";
              return <tr key={r.row + r.sku} className="border-t border-dark-border/60">
                <td className="px-2 py-1.5 tabular-nums text-dark-text3">{r.row}</td>
                <td className={`px-2 py-1.5 ${MONO} ${isSkipped ? "text-dark-text3 line-through" : ""}`}>{r.sku || "—"}</td>
                <td className={`px-2 py-1.5 ${MONO} ${isSkipped ? "text-dark-text3 line-through" : ""}`}>{r.order || "—"}{r.is_exchange && <span className="ml-1 text-[10px] font-bold text-amber-600 dark:text-amber-300">EXC</span>}</td>
                <td className="px-2 py-1.5 text-dark-text2">{r.channel || "—"}</td>
                <td className="px-2 py-1.5 tabular-nums">{r.qty ?? "—"}</td>
                <td className={`px-2 py-1.5 ${MONO}`}>{r.rack || "—"}{r.rack && r.rack_source === "memory" && <span className="ml-1 text-[10px] text-dark-text3">memory</span>}</td>
                <td className="px-2 py-1.5">{isSkipped
                  ? <span className="text-[11px] text-dark-text3">{r.error || RESULT_NOTE[r.result]}</span>
                  : r.section && <span className={`${PILL} ${SECTION_META[r.section].chip}`}>{SECTION_META[r.section].label}{r.is_closeout ? " · closeout" : ""}</span>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        {counts.read > preview.rows.length && <p className="mt-1 text-[11px] text-dark-text3">Showing the first {preview.rows.length} of {counts.read.toLocaleString()} rows.</p>}
      </div>}
    </div>
    <footer className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-dark-border bg-dark-bg2 px-5 py-3">
      <p className="text-[11px] text-dark-text3" aria-live="polite">
        {counts ? `Read ${plural(counts.read, "row")} · ${plural(counts.added, "new line")}${skipped ? ` · ${skipped} skipped` : ""}` : loading || readingFile ? "Reading…" : alternateSource && !source ? "No CSV selected" : "Nothing read yet"}
      </p>
      <div className="flex gap-2">
        <button type="button" disabled={alternateSourceBusy} onClick={onClose} className={BUTTON}>Cancel</button>
        <button type="button" disabled={fileControlsDisabled || loading || !counts || counts.added === 0} onClick={() => void add()} className={BUTTON_PRIMARY}>
          {busy ? "Adding…" : `Add ${counts?.added ?? 0} ${counts?.added === 1 ? "line" : "lines"}`}</button>
      </div>
    </footer>
  </>;
}
