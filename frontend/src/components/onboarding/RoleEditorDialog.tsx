import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "../../lib/api";
import { DuplicateForm } from "../task_management/DuplicateForm";
import { CustomDropdown } from "../ui/CustomDropdown";
import { TrackerDialog } from "./TrackerDialog";
import { worksheetFlag, worksheetFlagOptions } from "./worksheetFlags";
import type { WorksheetData, WorksheetRowVersion } from "./worksheetTypes";

export const NONE_ROLE_GROUP = "__none_roles__";
const roleFlagOptions = [...worksheetFlagOptions, { value: "", label: "None" }];

export function isNoneRoleFlag(value?: string) {
  const flag = value?.trim().toLowerCase();
  return !flag || flag === "none";
}

export interface RoleEntry {
  version?: WorksheetRowVersion;
  systemId: string;
  system: string;
  flags: Record<string, string>;
  duplicate: boolean;
}

export function roleEntry(headers: string[], row?: string[], version?: WorksheetRowVersion, initialRole = "", duplicate = false): RoleEntry {
  const flags = Object.fromEntries(headers.slice(2).flatMap((role, index) => {
    if (!role) return [];
    const flag = row ? worksheetFlag(row[index + 2]) : initialRole === NONE_ROLE_GROUP ? "" : role === initialRole ? "Y" : "N";
    return [[role, flag]];
  }));
  return { version, systemId: duplicate ? "" : row?.[0] ?? "", system: duplicate ? "" : row?.[1] ?? "", flags, duplicate };
}

interface SystemChoice {
  id: string;
  name: string;
}

export function RoleEditorDialog({ entry, path, existingSystemIds, onClose, onSave, onRefresh }: {
  entry: RoleEntry;
  path: string;
  existingSystemIds: string[];
  onClose: () => void;
  onSave: (data: WorksheetData, systemId: string) => void;
  onRefresh: () => void;
}) {
  const [systemId, setSystemId] = useState(entry.systemId);
  const [system, setSystem] = useState(entry.system);
  const [flags, setFlags] = useState(entry.flags);
  const [choices, setChoices] = useState<SystemChoice[] | null>(null);
  const [choicesError, setChoicesError] = useState("");
  const [choicesAttempt, setChoicesAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    request<SystemChoice[]>(`${path}/role-options`, { signal: controller.signal })
      .then(setChoices)
      .catch(reason => { if (!controller.signal.aborted) setChoicesError(reason instanceof Error ? reason.message : "Could not load systems."); });
    return () => controller.abort();
  }, [path, choicesAttempt]);

  const available = (choices ?? []).filter(choice => choice.id === entry.systemId || !existingSystemIds.includes(choice.id));
  if (entry.systemId && !available.some(choice => choice.id === entry.systemId)) {
    available.unshift({ id: entry.systemId, name: entry.system });
  }
  const options = available.map(choice => ({ value: choice.id, label: choice.name && choice.name !== choice.id ? `${choice.id} · ${choice.name}` : choice.id }));
  const flagChanges = Object.fromEntries(Object.entries(flags).flatMap(([key, value]) =>
    !entry.version || value !== entry.flags[key] ? [[key, value || null]] : []));
  const idChanged = systemId !== entry.systemId;
  const systemChanged = system.trim() !== entry.system;
  const canSave = entry.version
    ? (idChanged || systemChanged || Object.keys(flagChanges).length > 0) && (!systemChanged || Boolean(system.trim()))
    : Boolean(system.trim() && available.some(choice => choice.id === systemId));

  function selectSystem(id: string) {
    setSystemId(id);
    setSystem(id === entry.systemId ? entry.system : available.find(choice => choice.id === id)?.name ?? "");
  }

  function close() {
    if (!saving.current) onClose();
  }

  async function save() {
    if (!canSave || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await request<WorksheetData>(`${path}/role-row`, {
        method: entry.version ? "PATCH" : "POST",
        body: JSON.stringify({
          ...entry.version,
          ...(!entry.version || idChanged ? { system_id: systemId } : {}),
          ...(!entry.version || systemChanged ? { system: system.trim() } : {}),
          flags: flagChanges,
        }),
      });
      onSave(updated, systemId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this Roles entry.");
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 404)) onRefresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const fields = (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
      {error && <p role="alert" className="tm-fielderr sm:col-span-6">{error}</p>}
      <div className="flex min-w-0 flex-col gap-1.5 text-dark-text2 sm:col-span-3">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="shrink-0">System ID</span>
          {!choices && !choicesError && <span role="status" className="tm-muted truncate text-[11px] leading-none">Loading systems…</span>}
        </div>
        <CustomDropdown value={systemId} onChange={selectSystem} options={options} ariaLabel="System ID"
          placeholder="Choose a system" disabled={busy || !choices || !options.length} searchable appearance="input" portal matchTriggerWidth />
        {choicesError ? <div>
          <p role="alert" className="tm-fielderr">{choicesError}</p>
          <button type="button" className="tm-btn ghost sm" onClick={() => { setChoicesError(""); setChoicesAttempt(attempt => attempt + 1); }}>Retry</button>
        </div> : choices && !options.length && <p className="tm-muted">All systems already have a Roles entry.</p>}
      </div>
      <label className="flex min-w-0 flex-col gap-1.5 text-dark-text2 sm:col-span-3">
        System
        <input data-dialog-focus={entry.version ? "" : undefined} className="input-field w-full" value={system} disabled={busy}
          maxLength={500} onChange={event => setSystem(event.target.value)} />
      </label>
      {Object.entries(flags).map(([role, value]) => (
        <div key={role} className="flex min-w-0 flex-col gap-1.5 text-dark-text2 sm:col-span-2">
          <span>{role}</span>
          <CustomDropdown value={value} onChange={next => setFlags(current => ({ ...current, [role]: next }))}
            options={roleFlagOptions} ariaLabel={role} disabled={busy} appearance="input" portal matchTriggerWidth />
        </div>
      ))}
    </div>
  );

  if (entry.duplicate) return <DuplicateForm title="Duplicate Roles entry" busy={busy} canSubmit={canSave} onCancel={close} onSubmit={() => void save()}>{fields}</DuplicateForm>;

  return (
    <TrackerDialog title={entry.version ? `Edit ${entry.system || "Roles entry"}` : "Add Roles entry"} onClose={close}
      onSubmit={() => void save()} busy={busy} canSubmit={canSave} submitLabel={entry.version ? "Save changes" : "Add entry"}>
      {fields}
    </TrackerDialog>
  );
}
