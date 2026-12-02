import { useRef, useState } from "react";
import { ApiError, request } from "../../lib/api";
import { TrackerDialog } from "./TrackerDialog";
import type { WorksheetData, WorksheetRowVersion } from "./worksheetTypes";

export interface SettingEntry {
  version?: WorksheetRowVersion;
  nameColumn: number;
  fields: { column: number; label: string; value: string }[];
}

export function settingEntry(headers: string[], row?: string[], version?: WorksheetRowVersion, group?: { column: number; value: string }): SettingEntry {
  const named = headers.findIndex(header => header.toLowerCase() === "setting");
  const nameColumn = named >= 0 ? named : headers.findIndex(Boolean);
  return { version, nameColumn, fields: headers.flatMap((label, column) => label ? [{
    column, label, value: row ? row[column] ?? "" : column !== nameColumn && group?.column === column ? group.value : "",
  }] : []) };
}

export function SettingEditorDialog({ entry, path, onClose, onSave, onRefresh }: {
  entry: SettingEntry;
  path: string;
  onClose: () => void;
  onSave: (data: WorksheetData, createdId?: string) => void;
  onRefresh: () => void;
}) {
  const [draft, setDraft] = useState<Record<number, string>>({});
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);
  const creating = !entry.version;
  const nameField = entry.fields.find(field => field.column === entry.nameColumn);
  const name = draft[entry.nameColumn] ?? nameField?.value ?? "";
  const changes = Object.fromEntries(entry.fields.flatMap(field => {
    const value = (draft[field.column] ?? field.value).trim();
    return creating || value !== field.value ? [[field.label, value]] : [];
  }));
  const canSave = Boolean(name.trim()) && (creating || Object.keys(changes).length > 0);

  function close() {
    if (!saving.current) onClose();
  }

  async function save() {
    if (!canSave || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await request<WorksheetData>(`${path}/setting-row`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify({ changes, ...(creating ? { request_id: requestId } : entry.version) }),
      });
      onSave(updated, creating ? `SETTING-${requestId}` : undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this setting.");
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 404)) onRefresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <TrackerDialog title={creating ? "Add setting" : `Edit ${nameField?.value || "setting"}`} onClose={close}
      onSubmit={() => void save()} busy={busy} canSubmit={canSave} submitLabel={creating ? "Add setting" : "Save changes"}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {error && <p role="alert" className="tm-fielderr sm:col-span-2">{error}</p>}
        {entry.fields.map(field => {
          const multiline = field.column !== entry.nameColumn && (/notes?|description|detail/i.test(field.label) || field.value.includes("\n"));
          const value = draft[field.column] ?? field.value;
          const update = (next: string) => setDraft(current => ({ ...current, [field.column]: next }));
          return (
            <label key={field.column} className={`flex min-w-0 flex-col gap-1.5 text-dark-text2${multiline ? " sm:col-span-2" : ""}`}>
              {field.label}
              {multiline ? <textarea rows={2} className="input-field w-full resize-y" value={value} maxLength={50000} disabled={busy} onChange={event => update(event.target.value)} />
                : <input data-dialog-focus={field.column === entry.nameColumn ? "" : undefined} className="input-field w-full"
                  value={value} maxLength={50000} disabled={busy} onChange={event => update(event.target.value)} />}
            </label>
          );
        })}
      </div>
    </TrackerDialog>
  );
}
