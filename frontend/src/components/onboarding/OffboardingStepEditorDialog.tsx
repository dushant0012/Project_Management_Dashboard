import { useRef, useState } from "react";
import { ApiError, request } from "../../lib/api";
import { CustomDropdown } from "../ui/CustomDropdown";
import { TrackerDialog } from "./TrackerDialog";
import { worksheetFlag, worksheetFlagOptions } from "./worksheetFlags";
import type { WorksheetData, WorksheetRowVersion } from "./worksheetTypes";

const stepFields = {
  step: "Step",
  done_by: "Done by",
  shared_login_only: "Only if they had a shared login (Y/N)",
  active: "Active (Y/N)",
} as const;
const flagFields = ["shared_login_only", "active"] as const;

export interface OffboardingStepEntry {
  version?: WorksheetRowVersion;
  values: Record<keyof typeof stepFields, string>;
}

export function offboardingStepEntry(headers: string[], row?: string[], version?: WorksheetRowVersion, doneBy = ""): OffboardingStepEntry {
  const valueOf = (field: keyof typeof stepFields) => row?.[headers.findIndex(header => header.toLowerCase() === stepFields[field].toLowerCase())] ?? "";
  return { version, values: {
    step: valueOf("step"), done_by: row ? valueOf("done_by") : doneBy,
    shared_login_only: worksheetFlag(valueOf("shared_login_only")), active: worksheetFlag(valueOf("active")),
  } };
}

export function OffboardingStepEditorDialog({ entry, path, onClose, onSave, onRefresh }: {
  entry: OffboardingStepEntry;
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
  const changes = Object.fromEntries(Object.entries(draft).flatMap(([key, value]) => {
    const trimmed = value.trim();
    return creating || trimmed !== entry.values[key as keyof typeof stepFields] ? [[key, trimmed]] : [];
  }));
  const canSave = creating
    ? Boolean(draft.step.trim()) && flagFields.every(field => Boolean(draft[field]))
    : Object.keys(changes).length > 0 && (changes.step === undefined || Boolean(changes.step));

  function close() {
    if (!saving.current) onClose();
  }

  async function save() {
    if (!canSave || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await request<WorksheetData>(`${path}/step-row`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify({ ...changes, ...(creating ? { request_id: requestId } : entry.version) }),
      });
      onSave(updated, creating ? `STEP-${requestId}` : undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this step.");
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 404)) onRefresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <TrackerDialog title={creating ? "Add offboarding step" : `Edit ${entry.values.step || "offboarding step"}`} onClose={close}
      onSubmit={() => void save()} busy={busy} canSubmit={canSave} submitLabel={creating ? "Add step" : "Save changes"}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {error && <p role="alert" className="tm-fielderr sm:col-span-2">{error}</p>}
        <label className="flex min-w-0 flex-col gap-1.5 text-dark-text2 sm:col-span-2">
          Step
          <textarea data-dialog-focus rows={1} className="input-field w-full resize-y" value={draft.step} disabled={busy}
            maxLength={500} onChange={event => setDraft(current => ({ ...current, step: event.target.value }))} />
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 text-dark-text2 sm:col-span-2">
          Done by
          <input className="input-field w-full" value={draft.done_by} disabled={busy} maxLength={500}
            onChange={event => setDraft(current => ({ ...current, done_by: event.target.value }))} />
        </label>
        {flagFields.map(field => (
          <div key={field} className="flex min-w-0 flex-col gap-1.5 text-dark-text2">
            <span>{stepFields[field]}</span>
            <CustomDropdown value={draft[field]} onChange={value => setDraft(current => ({ ...current, [field]: value }))}
              options={worksheetFlagOptions} ariaLabel={stepFields[field]} placeholder="Choose Y or N"
              disabled={busy} appearance="input" portal matchTriggerWidth />
          </div>
        ))}
      </div>
    </TrackerDialog>
  );
}
