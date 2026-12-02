import { useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeLayer } from "../../task_management/escape";

/** Small dialog for a name: new task (with its list, priority and description), new list, rename. */
export function NameDialog({ title, initial, onSave, onCancel }: {
  title: string; initial: string; onSave: (name: string) => Promise<boolean>; onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEscapeLayer(onCancel);
  const submit = async () => {
    const value = name.trim();
    if (!value || busy) return;
    if (value === initial.trim()) { onCancel(); return; }
    setBusy(true);
    const ok = await onSave(value);
    setBusy(false);
    if (ok) onCancel();
  };
  // Portalled like the task pop-up, so it never opens behind it.
  return createPortal(
    <div className="tm-e tm-modal" style={{ left: "var(--tdo-sidebar-w, 60px)", zIndex: 120 }}>
      <div className="tm-mback" onClick={onCancel} aria-hidden />
      <form role="dialog" aria-modal="true" aria-label={title} className="tm-mpanel w-[min(460px,100%)] p-5"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h2 className="tm-head-font mb-4 text-xs">{title}</h2>
        <label className="flex flex-col gap-1.5 text-xs text-dark-text2">Name
          <input autoFocus autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} maxLength={300}
            className="h-9 rounded-md border border-dark-border bg-dark-bg2 px-3 text-xs text-dark-text outline-none focus:border-dark-accent focus:shadow-[0_0_0_3px_rgb(var(--accent)/0.12)]" />
        </label>
        {name.length >= 300 && <p role="alert" className="tm-fielderr">You've reached the 300-character limit for a name.</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="tm-btn ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" className="tm-btn" disabled={!name.trim() || busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </div>
  , document.body);
}
