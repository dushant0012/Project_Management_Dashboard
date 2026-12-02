import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileSpreadsheet, LayoutDashboard, Link2, Plus, X } from "lucide-react";
import { ecommerceApi, errorMessage, sidebarInset } from "../lib/ecommerce";

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (dashboardKey: string) => void;
}

type Mode = "blank" | "import";

const DEFAULT_FIELDS = ["", ""];

/** Creates an Ecommerce Management dashboard from the sidebar "+".

    Either a blank grid from named fields, or a one-time copy of a Google Sheet:
    the sheet is read once into the database and never touched again. */
export default function EcommerceDashboardDialog({ open, onClose, onCreated }: Props) {
  const [mode, setMode] = useState<Mode>("blank");
  const [label, setLabel] = useState("");
  const [fields, setFields] = useState<string[]>(DEFAULT_FIELDS);
  const [initialRows, setInitialRows] = useState(5);
  const [sourceUrl, setSourceUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [inset, setInset] = useState(0);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setMode("blank");
    setLabel("");
    setFields(DEFAULT_FIELDS);
    setInitialRows(5);
    setSourceUrl("");
    setError("");
    setSaving(false);
    setInset(sidebarInset());
    requestAnimationFrame(() => nameRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !saving) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, saving, onClose]);

  if (!open) return null;

  const cleanFields = fields.map(field => field.trim()).filter(Boolean);
  const looksLikeSheet = /docs\.google\.com\/spreadsheets\/d\//.test(sourceUrl);
  const ready = !!label.trim() && (mode === "blank" ? cleanFields.length > 0 : looksLikeSheet);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!label.trim()) { setError("Enter a dashboard name."); return; }
    if (mode === "blank" && cleanFields.length === 0) { setError("Add at least one field."); return; }
    if (mode === "import" && !looksLikeSheet) { setError("Paste a Google Sheets link."); return; }
    setSaving(true);
    setError("");
    try {
      const created = await ecommerceApi.create(mode === "blank"
        ? { label: label.trim(), fields: cleanFields, initial_rows: initialRows }
        : { label: label.trim(), source_url: sourceUrl.trim() });
      onCreated(created.key);
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };

  const tab = (value: Mode, Icon: typeof FileSpreadsheet, text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === value}
      onClick={() => { setMode(value); setError(""); }}
      className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
        mode === value ? "bg-dark-bg2 text-dark-text shadow-sm" : "text-dark-text3 hover:text-dark-text"
      }`}
    >
      <Icon size={13} /> {text}
    </button>
  );

  return createPortal(
    <div className="fixed inset-y-0 right-0 z-[100] flex items-center justify-center p-4" style={{ left: inset }}>
      <div className="tdo-dialog-scrim absolute inset-0" onMouseDown={() => { if (!saving) onClose(); }} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ecommerce-dashboard-title"
        className="tdo-dialog-panel card relative flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-xl border-dark-border bg-dark-bg2 p-6 text-dark-text shadow-2xl"
      >
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          aria-label="Close"
          className="absolute right-4 top-4 text-dark-text3 transition-colors hover:text-dark-text disabled:opacity-40"
        >
          <X size={16} />
        </button>

        <h3 id="ecommerce-dashboard-title" className="flex shrink-0 items-center gap-2 border-b border-dark-border/40 pb-3 text-sm font-bold text-dark-text">
          <LayoutDashboard size={16} className="text-indigo-400" />
          New Ecommerce dashboard
        </h3>

        <div role="tablist" aria-label="How to start" className="mt-4 flex shrink-0 gap-1 rounded-lg border border-dark-border bg-dark-bg3/60 p-1">
          {tab("blank", FileSpreadsheet, "Blank dashboard")}
          {tab("import", Link2, "Import from sheet")}
        </div>
        <p className="mt-3 mb-4 shrink-0 text-[11px] leading-relaxed text-dark-text3">
          {mode === "blank"
            ? "Name the columns to start with. You can add, rename or delete rows and columns any time."
            : "The sheet's rows and columns are copied into the dashboard once. After that it's fully editable here and no longer linked to the sheet."}
        </p>

        {error && (
          <div role="alert" className="mb-4 shrink-0 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col space-y-4">
          <div className="custom-scrollbar flex-1 space-y-4 overflow-y-auto pb-2 pr-1">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="ecommerce-dashboard-name" className="text-[10px] font-semibold uppercase tracking-wide text-dark-text2">
                Dashboard name *
              </label>
              <input
                id="ecommerce-dashboard-name"
                ref={nameRef}
                type="text"
                required
                maxLength={80}
                value={label}
                onChange={event => setLabel(event.target.value)}
                placeholder="e.g. Shipping Rates"
                className="input-field w-full text-xs"
              />
            </div>

            {mode === "blank" ? (
              <div className="space-y-2.5 rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-dark-text2">Columns *</span>
                  <button
                    type="button"
                    onClick={() => setFields(current => [...current, ""])}
                    disabled={fields.length >= 200}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-400 hover:text-indigo-300 disabled:opacity-40"
                  >
                    <Plus size={11} /> Add column
                  </button>
                </div>
                {fields.map((field, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={field}
                      onChange={event => setFields(current => current.map((item, itemIndex) => itemIndex === index ? event.target.value : item))}
                      placeholder={`Column ${index + 1}`}
                      aria-label={`Column ${index + 1}`}
                      className="input-field flex-1 text-xs"
                    />
                    {fields.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setFields(current => current.filter((_, itemIndex) => itemIndex !== index))}
                        className="text-dark-text3 hover:text-red-400"
                        aria-label={`Remove column ${index + 1}`}
                        title="Remove column"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                ))}
                <label className="flex items-center justify-between gap-3 pt-1 text-[10px] font-semibold uppercase tracking-wide text-dark-text2">
                  Starting rows
                  <input
                    type="number"
                    min={0}
                    max={1000}
                    value={initialRows}
                    onChange={event => setInitialRows(Math.max(0, Math.min(1000, Number(event.target.value) || 0)))}
                    className="input-field w-24 text-xs"
                  />
                </label>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="ecommerce-dashboard-source" className="text-[10px] font-semibold uppercase tracking-wide text-dark-text2">
                  Google Sheet link *
                </label>
                <input
                  id="ecommerce-dashboard-source"
                  type="url"
                  value={sourceUrl}
                  onChange={event => setSourceUrl(event.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/…"
                  className="input-field w-full text-xs"
                />
                <p className="text-[10px] leading-relaxed text-dark-text3">
                  Open the tab you want and copy the link from the address bar. The sheet needs “Anyone with the link can view” sharing.
                </p>
              </div>
            )}
          </div>

          <div className="flex shrink-0 justify-end gap-2 border-t border-dark-border/40 pt-4">
            <button type="button" onClick={onClose} disabled={saving} className="btn-secondary text-xs">Cancel</button>
            <button type="submit" disabled={saving || !ready} className="btn-primary text-xs disabled:opacity-50">
              {saving ? (mode === "import" ? "Importing…" : "Creating…") : mode === "import" ? "Import dashboard" : "Create dashboard"}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
