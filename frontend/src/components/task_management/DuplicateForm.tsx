import { type ReactNode } from "react";
import { TaskFormDialog } from "./TaskFormDialog";

export function DuplicateForm({ title, children, busy, canSubmit, onCancel, onSubmit }: {
  title: string;
  children: ReactNode;
  busy: boolean;
  canSubmit: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <TaskFormDialog title={title} onClose={onCancel} closeDisabled={busy}
      onSubmit={() => { if (canSubmit && !busy) onSubmit(); }} actions={
        <div className="ml-auto flex items-center gap-2">
          <button type="button" className="tm-btn ghost" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="submit" className="tm-btn" disabled={!canSubmit || busy}>{busy ? "Duplicating…" : "Duplicate"}</button>
        </div>
      }>
      <div>{children}</div>
    </TaskFormDialog>
  );
}
