import { useRef, useState } from "react";
import { ApiError, request } from "../../lib/api";
import { CustomDropdown } from "../ui/CustomDropdown";
import { TrackerDialog } from "./TrackerDialog";
import { worksheetFlag, worksheetFlagOptions } from "./worksheetFlags";
import type { WorksheetData, WorksheetRowVersion } from "./worksheetTypes";

export const SYSTEM_FIELDS = {
  system: "System",
  category: "Category",
  sensitive: "Sensitive (Y/N)",
  shared_login: "Shared login (Y/N)",
  active: "Active (Y/N)",
  granted_by: "Granted by",
  backup: "Backup",
  how_to_give_access: "How to give access",
  how_to_remove_access: "How to remove access",
  link: "Link",
} as const;

type SystemField = keyof typeof SYSTEM_FIELDS;
type SystemValues = Record<SystemField, string>;
const fieldNames = Object.keys(SYSTEM_FIELDS) as SystemField[];
export const SYSTEM_FLAGS = ["sensitive", "shared_login", "active"] as const;
export const SYSTEM_SECTIONS = SYSTEM_FLAGS.map(field => ({ field, label: SYSTEM_FIELDS[field] }));

export interface SystemEntry {
  version?: WorksheetRowVersion;
  values: SystemValues;
}

export function isSystemUrl(value: string) {
  if (!/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return false;
  try { return Boolean(new URL(value).hostname); } catch { return false; }
}

export function systemEntry(headers: string[], row?: string[], version?: WorksheetRowVersion): SystemEntry {
  const values = Object.fromEntries(fieldNames.map(key => {
    const column = headers.findIndex(label => label.toLowerCase() === SYSTEM_FIELDS[key].toLowerCase());
    const value = row?.[column] ?? "";
    if (key === "sensitive" || key === "shared_login" || key === "active") {
      return [key, worksheetFlag(value)];
    }
    return [key, key === "link" && !isSystemUrl(value) ? "" : value];
  })) as SystemValues;
  return { version, values };
}

export function SystemEditorDialog({ entry, categories, path, onClose, onSave, onRefresh }: {
  entry: SystemEntry;
  categories: string[];
  path: string;
  onClose: () => void;
  onSave: (data: WorksheetData, createdId?: string) => void;
  onRefresh: () => void;
}) {
  const [draft, setDraft] = useState(entry.values);
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);
  const creating = !entry.version;
  const invalidLink = Boolean(draft.link.trim()) && !isSystemUrl(draft.link.trim());
  const changes = Object.fromEntries(fieldNames.flatMap(key => {
    const value = draft[key].trim();
    return !creating && value === entry.values[key] ? [] : [[key, value]];
  }));
  const canSave = !invalidLink && (creating
    ? Boolean(draft.system.trim()) && SYSTEM_FLAGS.every(key => Boolean(draft[key]))
    : Object.keys(changes).length > 0 && (changes.system === undefined || Boolean(changes.system)));
  const categoryOptions = [
    { value: "", label: "No category" },
    ...categories.map(value => ({ value, label: value })),
  ];

  function close() {
    if (!saving.current) onClose();
  }

  async function save() {
    if (!canSave || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await request<WorksheetData>(`${path}/system-row`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify({ ...changes, ...(creating ? { request_id: requestId } : entry.version) }),
      });
      onSave(updated, creating ? `S-${requestId}` : undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this system.");
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 404)) onRefresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <TrackerDialog title={creating ? "Add system" : `Edit ${entry.values.system || "system"}`} onClose={close}
      onSubmit={() => void save()} busy={busy} canSubmit={canSave} submitLabel={creating ? "Add system" : "Save changes"}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
        {error && <p role="alert" className="tm-fielderr sm:col-span-6">{error}</p>}
        {fieldNames.map(key => {
          const label = SYSTEM_FIELDS[key];
          const setValue = (value: string) => setDraft(current => ({ ...current, [key]: value }));
          if (key === "category" || key === "sensitive" || key === "shared_login" || key === "active") {
            return (
              <div key={key} className={`flex min-w-0 flex-col gap-1.5 text-dark-text2 ${key === "category" ? "sm:col-span-3" : "sm:col-span-2"}`}>
                <span>{label}</span>
                <CustomDropdown value={draft[key]} onChange={setValue} options={key === "category" ? categoryOptions : worksheetFlagOptions}
                  ariaLabel={label} placeholder={key === "category" ? "Choose a category" : "Choose Y or N"}
                  disabled={busy} searchable={key === "category"} appearance="input" portal matchTriggerWidth />
              </div>
            );
          }
          const multiline = key === "how_to_give_access" || key === "how_to_remove_access";
          return (
            <label key={key} className={`flex min-w-0 flex-col gap-1.5 text-dark-text2 ${multiline || key === "link" ? "sm:col-span-6" : "sm:col-span-3"}`}>
              {label}
              {multiline ? <textarea rows={3} className="input-field w-full" disabled={busy} value={draft[key]} maxLength={50000}
                onChange={event => setValue(event.target.value)} />
                : <input type={key === "link" ? "url" : "text"} data-dialog-focus={key === "system" ? "" : undefined}
                  placeholder={key === "link" ? "https://…" : undefined} className="input-field w-full" disabled={busy}
                  value={draft[key]} maxLength={key === "link" ? 50000 : key === "system" ? 300 : 500} onChange={event => setValue(event.target.value)} />}
              {key === "link" && invalidLink && <span className="tm-fielderr">Enter a valid http:// or https:// URL.</span>}
            </label>
          );
        })}
      </div>
    </TrackerDialog>
  );
}
