import { useRef, useState } from "react";
import { ApiError, request } from "../../lib/api";
import { CustomDropdown } from "../ui/CustomDropdown";
import { TrackerDialog } from "./TrackerDialog";
import { worksheetFlag, worksheetFlagOptions } from "./worksheetFlags";
import type { WorksheetData, WorksheetRowVersion } from "./worksheetTypes";

const listFields = { admins: "Admins", flag: "Y/N", type: "Type", status: "Status", state: "State" } as const;
const fieldKeys = Object.keys(listFields) as (keyof typeof listFields)[];
const flagOptions = [{ value: "", label: "Blank" }, ...worksheetFlagOptions];

export interface ListEntry {
  version?: WorksheetRowVersion;
  values: Record<keyof typeof listFields, string>;
}

export function listEntry(headers: string[], row?: string[], version?: WorksheetRowVersion): ListEntry {
  const values = Object.fromEntries(fieldKeys.map(key => {
    const column = headers.findIndex(header => header.toLowerCase() === listFields[key].toLowerCase());
    const value = row?.[column] ?? "";
    return [key, key === "flag" ? worksheetFlag(value) : value];
  })) as ListEntry["values"];
  return { version, values };
}

export function ListEditorDialog({ entry, path, onClose, onSave, onRefresh }: {
  entry: ListEntry;
  path: string;
  onClose: () => void;
  onSave: (data: WorksheetData) => void;
  onRefresh: () => void;
}) {
  const [draft, setDraft] = useState(entry.values);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);
  const creating = !entry.version;
  const changes = Object.fromEntries(fieldKeys.flatMap(key => {
    const value = draft[key].trim();
    return creating || value !== entry.values[key] ? [[key, key === "flag" ? value || null : value]] : [];
  }));
  const canSave = creating ? Object.values(draft).some(value => value.trim()) : Object.keys(changes).length > 0;

  async function save() {
    if (!canSave || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await request<WorksheetData>(`${path}/list-row`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify({ ...changes, ...entry.version }),
      });
      onSave(updated);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this Lists entry.");
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 404)) onRefresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <TrackerDialog title={creating ? "Add Lists entry" : "Edit Lists entry"} onClose={() => { if (!saving.current) onClose(); }}
      onSubmit={() => void save()} busy={busy} canSubmit={canSave} submitLabel={creating ? "Add entry" : "Save changes"}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {error && <p role="alert" className="tm-fielderr sm:col-span-2">{error}</p>}
        {fieldKeys.map(key => key === "flag" ? (
          <div key={key} className="flex min-w-0 flex-col gap-1.5 text-dark-text2">
            <span>{listFields[key]}</span>
            <CustomDropdown value={draft.flag} onChange={flag => setDraft(current => ({ ...current, flag }))}
              options={flagOptions} ariaLabel={listFields[key]} disabled={busy} appearance="input" portal matchTriggerWidth />
          </div>
        ) : (
          <label key={key} className="flex min-w-0 flex-col gap-1.5 text-dark-text2">
            {listFields[key]}
            <input data-dialog-focus={key === "admins" ? true : undefined} className="input-field w-full" value={draft[key]} disabled={busy} maxLength={500}
              onChange={event => setDraft(current => ({ ...current, [key]: event.target.value }))} />
          </label>
        ))}
      </div>
    </TrackerDialog>
  );
}
