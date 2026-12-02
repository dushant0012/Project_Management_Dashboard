import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "../../lib/api";
import { expandDefaultTagGroups, SheetTagsPanel, type SheetTagCatalog, type SheetTagCategory } from "../SheetTagsPanel";
import { useEscapeLayer } from "../task_management/escape";
import type { Approval, Asset, Assets } from "../task_management/model";
import { TaskFilesTab } from "../task_management/popup/parts";
import { RecordSubtasks } from "../task_management/popup/StepsTab";
import type { ChecklistItem } from "../task_template/views/checklist";
import { ConfirmDialog } from "./ConfirmDialog";

export type CustomerRecordSection = "steps" | "files" | "tags";

type SavedFiles = { files: (Asset & { added_at?: string })[]; approvals: Record<string, Approval> };
type RecordWork = SavedFiles & { subtasks: ChecklistItem[] };
type FileChange =
  | { target: "files"; op: "add"; kind: Asset["kind"]; value: { url: string; id: string } }
  | { target: "files"; op: "update"; id: string; value: { name: string } }
  | { target: "files"; op: "delete"; id: string }
  | { target: "approvals"; op: "set"; id: string; value: Partial<Approval> }
  | { target: "approvals"; op: "set_all"; status: string };

function CustomerRecordTags({ path, canEdit }: { path: string; canEdit: boolean }) {
  const load = useCallback(async () => {
    const catalog = await request<SheetTagCatalog>(path, { cache: "no-store" });
    return { ...catalog, categories: expandDefaultTagGroups(catalog.categories) };
  }, [path]);
  const save = useCallback((categories: SheetTagCategory[], selectedTags: string[], _previous: string[], revision?: string) => {
    if (!revision) return Promise.reject(new Error("Reload the tags before saving."));
    return request<SheetTagCatalog>(path, { method: "PUT", body: JSON.stringify({ categories, selected_tags: selectedTags, revision }) });
  }, [path]);
  return <SheetTagsPanel value={{}} onChange={() => undefined} canEdit={canEdit} storage="record" tagMaxLength={40}
    loadTagCatalog={load} saveTagCatalog={save} />;
}

export function CustomerRecordSections({ customerId, sections, canEdit }: {
  customerId?: number; sections: readonly CustomerRecordSection[]; canEdit: boolean;
}) {
  const path = `/customer-master/record-work/${customerId}`;
  const [work, setWork] = useState<RecordWork | null>(null);
  const [loadError, setLoadError] = useState("");
  const [fileError, setFileError] = useState("");
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [fileToRemove, setFileToRemove] = useState<Asset | null>(null);
  const pending = useRef(false);
  const needsWork = sections.includes("steps") || sections.includes("files");
  const shouldLoad = Boolean(customerId && needsWork && !work);
  useEscapeLayer(() => setFileToRemove(null), Boolean(fileToRemove));

  useEffect(() => {
    if (!shouldLoad) return;
    const controller = new AbortController();
    setLoadError("");
    void request<RecordWork>(path, { cache: "no-store", signal: controller.signal }).then(record => {
      if (!controller.signal.aborted) setWork(record);
    }, error => {
      if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Could not load this customer’s work.");
    });
    return () => controller.abort();
  }, [path, shouldLoad, retry]);

  async function saveSteps(subtasks: ChecklistItem[]) {
    if (!work || !canEdit || pending.current) return null;
    pending.current = true;
    setSaving(true);
    try {
      const updated = await request<ChecklistItem[]>(`${path}/subtasks`, {
        method: "PUT", body: JSON.stringify({ subtasks, previous: work.subtasks }),
      });
      setWork(current => current && { ...current, subtasks: updated });
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        try { setWork(await request<RecordWork>(path, { cache: "no-store" })); } catch { /* keep the current data and surface the save error */ }
      }
      return error instanceof Error ? error.message : "Could not save subtasks.";
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  async function saveFiles(change: FileChange) {
    if (!work || !canEdit || pending.current) return;
    pending.current = true;
    setSaving(true);
    setFileError("");
    try {
      const updated = await request<SavedFiles>(`${path}/files`, { method: "PATCH", body: JSON.stringify(change) });
      setWork(current => current && { ...current, ...updated });
    } catch (error) {
      setFileError(error instanceof Error ? error.message : "Could not save files.");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  if (sections.length === 0) return null;
  if (!customerId) return <p className="tm-e tm-empty">Refresh Customer Master and reopen this customer to load their work.</p>;

  const assets: Assets = { source: [], images: [], videos: [] };
  for (const file of work?.files ?? []) assets[file.kind]?.push({ ...file, addedAt: file.addedAt ?? file.added_at });

  return <div className="tm-e space-y-4">
    {needsWork && !work && (loadError ? <p role="alert" className="tm-fielderr">{loadError}{" "}
      <button type="button" className="tm-link" onClick={() => setRetry(value => value + 1)}>Try again</button>
    </p> : <p role="status" className="tm-muted">Loading customer work…</p>)}
    {sections.map(section => {
      if (section === "tags") return <CustomerRecordTags key={section} path={`${path}/tags`} canEdit={canEdit} />;
      if (!work) return null;
      if (section === "steps") return <RecordSubtasks key={section} list={work.subtasks} canEdit={canEdit && !saving}
        viewStorageKey="tdo.customerMaster.subtasksView" onChange={saveSteps} />;
      return <fieldset key={section} disabled={saving} aria-busy={saving} className="flex min-w-0 flex-col gap-3.5">
        <TaskFilesTab files={assets} approvals={work.approvals} canEdit={canEdit} canReview={canEdit} recordLabel="this customer"
          onAdd={(kind, url, id) => void saveFiles({ target: "files", op: "add", kind, value: { url, id } })}
          onRename={(file, name) => void saveFiles({ target: "files", op: "update", id: file.id, value: { name } })}
          onRemove={setFileToRemove}
          onApproval={(_, value, file) => void saveFiles({ target: "approvals", op: "set", id: file.id, value })}
          onApproveAll={status => void saveFiles({ target: "approvals", op: "set_all", status })} />
        {fileError && <p className="tm-fielderr" role="alert">{fileError}</p>}
      </fieldset>;
    })}
    {fileToRemove && <ConfirmDialog open title="Remove this file?" detail={fileToRemove.name} confirmLabel="Remove" cancelLabel="Cancel" confirmVariant="solid"
      onCancel={() => setFileToRemove(null)} onConfirm={() => {
        void saveFiles({ target: "files", op: "delete", id: fileToRemove.id });
        setFileToRemove(null);
      }} />}
  </div>;
}
