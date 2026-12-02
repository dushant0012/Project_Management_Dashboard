import { type ReactNode } from "react";
import { TaskFormDialog } from "../task_management/TaskFormDialog";

export function TrackerDialog({ title, onClose, onSubmit, submitLabel, busy, canSubmit = true, children }: {
  title: string;
  onClose: () => void;
  onSubmit: () => void;
  submitLabel: ReactNode;
  busy: boolean;
  canSubmit?: boolean;
  children: ReactNode;
}) {
  return (
    <TaskFormDialog title={title} onClose={onClose} closeLabel="Close dialog" closeDisabled={busy}
      onSubmit={() => { if (canSubmit && !busy) onSubmit(); }} actions={
        <div className="ml-auto flex items-center gap-2">
          <button type="button" className="tm-btn ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="tm-btn" disabled={busy || !canSubmit}>{busy ? "Saving…" : submitLabel}</button>
        </div>
      }>
      {children}
    </TaskFormDialog>
  );
}
