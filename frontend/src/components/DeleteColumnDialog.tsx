import { ConfirmDialog } from "./customer-master/ConfirmDialog";

/**
 * The one "delete column" confirmation. Every place a custom column can be
 * deleted (the Columns menu and the ⋯ on the header) renders this, so the
 * wording can never drift between them. The name sits in the body, where a
 * long name can wrap, instead of in the title.
 */
export function DeleteColumnDialog({ open, label, surface, restorable, busy = false, canConfirm = true, error, onConfirm, onCancel }: {
  open: boolean;
  label: string;
  /** Where it disappears from, e.g. "the Pic Bank sheet" or "this table". */
  surface: string;
  /** True when Settings → Recycle Bin can bring it back. */
  restorable: boolean;
  busy?: boolean;
  canConfirm?: boolean;
  /** Shown under the text when the delete failed. */
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return <ConfirmDialog open={open} size="md" title="Delete this column?"
    detail={<>
      <span className="block break-words font-semibold" title={label}>“{label}”</span>
      It disappears from {surface} for everyone. Saved values are kept
      {restorable ? <>, and an admin can restore it from <strong>Settings → Recycle Bin</strong>.</> : "."}
      {error && <span role="alert" className="mt-2 block text-rose-600 dark:text-rose-400">{error}</span>}
    </>}
    confirmLabel="Yes, delete" cancelLabel="No" busy={busy} busyLabel="Deleting..." canConfirm={canConfirm}
    onConfirm={onConfirm} onCancel={onCancel} />;
}
