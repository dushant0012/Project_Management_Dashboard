import { useCallback, useEffect, useRef, useState } from "react";
import { api, request, type SopSubtask } from "../../lib/api";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { expandDefaultTagGroups, SheetTagsPanel, type SheetTagCatalog, type SheetTagCategory } from "../SheetTagsPanel";
import { useEscapeLayer } from "../task_management/escape";
import { RecordSubtasks, StepsTab } from "../task_management/popup/StepsTab";
import type { ChecklistItem } from "../task_template/views/checklist";

const stepsViewKey = "tdo.sop.subtasks.view";

export function SopDetailTags({ recordKey, canEdit }: { recordKey: string; canEdit: boolean }) {
  const path = `/sop/tasks/detail-tags?${new URLSearchParams({ key: recordKey })}`;
  const load = useCallback(async () => {
    const catalog = await request<SheetTagCatalog>(path, { cache: "no-store" });
    return { ...catalog, categories: expandDefaultTagGroups(catalog.categories) };
  }, [path]);
  const save = useCallback((categories: SheetTagCategory[], selected_tags: string[], _previousNames: string[], revision?: string) => {
    if (!revision) return Promise.reject(new Error("Reload the tags before saving."));
    return request<SheetTagCatalog>(path, { method: "PUT", body: JSON.stringify({ categories, selected_tags, revision }) });
  }, [path]);
  return <SheetTagsPanel value={{}} canEdit={canEdit} onChange={() => {}} storage="record" tagMaxLength={40}
    loadTagCatalog={load} saveTagCatalog={save} />;
}

const toChecklist = (subtasks: SopSubtask[]): ChecklistItem[] => subtasks.map(subtask => ({
  id: String(subtask.sheet_row), text: subtask.subtask, done: Boolean(subtask.status?.done),
}));

export function SopWorkOrderSubtasks({ id, subtasks, canEdit, onSaved }: {
  id: number; subtasks: SopSubtask[]; canEdit: boolean; onSaved: () => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<ChecklistItem | null>(null);
  const pending = useRef(Promise.resolve());
  useEscapeLayer(() => setRemoving(null), Boolean(removing));

  const run = (change: () => Promise<unknown>) => {
    if (!canEdit) return;
    pending.current = pending.current.then(async () => {
      setError("");
      try {
        await change();
        await onSaved();
      } catch (error) {
        setError(error instanceof Error ? error.message : "Could not save this subtask.");
      }
    });
  };

  return <section className="space-y-3">
    <StepsTab checklist steps={toChecklist(subtasks)} canEdit={canEdit} viewStorageKey={stepsViewKey}
      onAdd={(title, _clientId, status) => run(() => api.workOrders.subtasks.create(id, { title, status: status === "Done" ? "completed" : "open" }))}
      onUpdate={(step, { text, status, done }) => {
        const completed = status ? status === "Done" : done;
        run(() => api.workOrders.subtasks.update(id, Number(step.id), {
          ...(text === undefined ? {} : { title: text }),
          ...(completed === undefined ? {} : { status: completed ? "completed" : "open", is_completed: completed }),
        }));
      }}
      onDelete={step => setRemoving(step)} />
    {error && <p className="tm-fielderr" role="alert">{error}</p>}
    {removing && <ConfirmDialog open title="Delete this subtask?" detail={removing.text} confirmLabel="Delete" confirmVariant="solid"
      onCancel={() => setRemoving(null)} onConfirm={() => {
        run(() => api.workOrders.subtasks.delete(id, Number(removing.id)));
        setRemoving(null);
      }} />}
  </section>;
}

export function SopSheetSubtasks({ recordKey, subtasks, canEdit }: {
  recordKey: string; subtasks: SopSubtask[]; canEdit: boolean;
}) {
  const path = `/sop/tasks/detail-subtasks?${new URLSearchParams({ key: recordKey })}`;
  const [list, setList] = useState<ChecklistItem[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const active = useRef<AbortController | null>(null);

  const load = useCallback(async (signal: AbortSignal) => {
    setLoadError("");
    try {
      const updated = await request<ChecklistItem[]>(path, { signal, cache: "no-store" });
      if (!signal.aborted) setList(updated);
    } catch (error) {
      if (!signal.aborted) setLoadError(error instanceof Error ? error.message : "Could not load subtasks.");
    }
  }, [path]);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function save(next: ChecklistItem[]) {
    const signal = active.current?.signal;
    if (!canEdit || !list || !signal || signal.aborted || saving) return null;
    setSaving(true);
    try {
      const updated = await request<ChecklistItem[]>(path, {
        method: "PUT", body: JSON.stringify({ subtasks: next, previous: list }),
      });
      if (!signal.aborted) setList(updated);
      return null;
    } catch (error) {
      if (!signal.aborted && (error as { status?: number })?.status === 409) await load(signal);
      return error instanceof Error ? error.message : "Could not save subtasks.";
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  return <div className="space-y-5">
    {subtasks.length > 0 && <section>
      <div className="tm-head2"><b>Sheet subtasks</b></div>
      <StepsTab checklist steps={toChecklist(subtasks)} canEdit={false} viewStorageKey="tdo.sop.sheetSubtasks.view"
        onAdd={() => {}} onUpdate={() => {}} onDelete={() => {}} />
    </section>}
    {loadError && <p className="tm-fielderr" role="alert">{loadError}{" "}
      <button className="tm-btn ghost sm" type="button" onClick={() => { if (active.current) void load(active.current.signal); }}>Retry</button>
    </p>}
    {!list && !loadError && <p className="tm-muted" role="status">Loading subtasks…</p>}
    {list && <section>
      {subtasks.length > 0 && <div className="tm-head2"><b>Additional subtasks</b></div>}
      <RecordSubtasks list={list} canEdit={canEdit && !saving && !loadError} viewStorageKey={stepsViewKey} onChange={save} />
    </section>}
  </div>;
}
