import { useEffect, useState } from "react";

export function HeaderNameEditor({ label, headerName, onRenameHeader }: { label: string; headerName: string; onRenameHeader: (name: string) => Promise<void> }) {
  const [name, setName] = useState(headerName);
  useEffect(() => { setName(headerName); }, [headerName]);
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState("");
  const [nameSaved, setNameSaved] = useState(false);
  const saveName = async (next: string) => {
    const trimmed = next.trim();
    if (!trimmed) { setNameError("Enter a header name."); return; }
    setSavingName(true); setNameError(""); setNameSaved(false);
    try { await onRenameHeader(trimmed); setName(trimmed); setNameSaved(true); }
    catch { setNameError("Couldn't save the header name. Try again."); }
    finally { setSavingName(false); }
  };
  return (
      <form className="mb-4 border-b border-dark-border pb-3" onSubmit={event => { event.preventDefault(); void saveName(name); }}>
        <label className="block text-xs">Header name<input aria-label="Header name" maxLength={80} disabled={savingName} className="input-field mt-2 w-full" value={name} onChange={event => { setName(event.target.value); setNameSaved(false); setNameError(""); }} /></label>
        <div className="mt-2 flex items-center justify-between gap-2">
          <button type="button" disabled={savingName || (headerName || label) === label} className="text-xs text-dark-text3 disabled:opacity-40" onClick={() => void saveName(label)}>Reset name</button>
          <button type="submit" disabled={savingName || !name.trim() || name.trim() === (headerName || label)} className="rounded bg-indigo-600 px-3 py-1.5 text-xs text-white disabled:opacity-40">{savingName ? "Saving..." : "Save name"}</button>
        </div>
        {nameError && <p role="alert" className="mt-2 text-xs text-red-500">{nameError}</p>}
        {nameSaved && <p role="status" className="mt-2 text-xs text-emerald-600">Header name saved</p>}
      </form>
  );
}
