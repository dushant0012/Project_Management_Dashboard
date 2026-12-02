import { useEffect, useState } from "react";
import { Check, Pencil, X } from "lucide-react";
import { ASSET_FIELD_CONTROL } from "./StyleHubOptionCombo";

export function InlineAssetText({ value, canEdit, onSave, label = "value", placeholder, align = "start" }: {
  value: string; canEdit: boolean; onSave: (value: string) => Promise<void>; label?: string; placeholder?: string;
  /** "center" lines the text up under a centred column header. */
  align?: "start" | "center";
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!editing) setDraft(value); }, [value, editing]);
  useEffect(() => { if (!canEdit) setEditing(false); }, [canEdit]);
  const cancel = () => { setEditing(false); setDraft(value); setError(""); };
  const save = async () => {
    if (saving || !canEdit) return;
    setSaving(true); setError("");
    try { await onSave(draft.trim()); setEditing(false); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save"); }
    finally { setSaving(false); }
  };
  const action = "grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 focus-visible:ring-2 focus-visible:ring-dark-accent disabled:opacity-50";
  return <div className="min-w-0" onClick={event => event.stopPropagation()}>
    {editing ? <div className="flex min-w-0 items-center gap-1">
      <input autoFocus aria-label={label} value={draft} placeholder={placeholder} disabled={saving} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void save(); } if (event.key === "Escape") { event.stopPropagation(); cancel(); } }} className={ASSET_FIELD_CONTROL} />
      <button type="button" className={action} aria-label={`Save ${label}`} disabled={saving} onClick={() => { void save(); }}><Check size={14} /></button>
      <button type="button" className={action} aria-label={`Cancel editing ${label}`} disabled={saving} onClick={cancel}><X size={14} /></button>
    </div> : <div className={`flex min-w-0 items-center gap-0.5 ${align === "center" ? "justify-center" : ""}`}><span className="min-w-0 truncate text-xs text-dark-text" title={value}>{value || placeholder || "—"}</span>
      {canEdit && <button type="button" className={action} aria-label={`Edit ${label}`} onClick={() => { setDraft(value); setEditing(true); }}><Pencil size={12} /></button>}
    </div>}
    {error && <p role="alert" className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{error}</p>}
  </div>;
}
