import { useEffect } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle,  Trash2 } from "lucide-react";

interface Props {
  isOpen: boolean;
  taskTitle: string;
  loading?: boolean;
  /** Why the last attempt failed, shown in the dialog instead of failing silently. */
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDeleteModal({
  isOpen,
  taskTitle,
  loading = false,
  error = "",
  onConfirm,
  onCancel,
}: Props) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, loading, onCancel]);

  if (!isOpen) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Confirm Delete Task"
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 animate-in fade-in duration-150"
      /* A plain dim, no blur: the task being deleted stays readable behind the
         dialog. Inline so the light-theme rewrite of slate/black utilities
         cannot turn it opaque. */
      style={{ backgroundColor: "rgba(15, 23, 42, 0.35)" }}
      onClick={loading ? undefined : onCancel}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-dark-border dark:bg-dark-bg"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-400">
            <Trash2 size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-bold text-slate-900 dark:text-dark-text">
              Delete Task
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-dark-text3">
              Are you sure you want to delete{" "}
              <span className="font-semibold text-slate-800 dark:text-dark-text">
                "{taskTitle}"
              </span>
              ? This will remove all associated subtasks, checklists, and attachments.
            </p>
          </div>
        </div>

        {error && (
          <p role="alert" className="mt-4 rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
            {error}
          </p>
        )}

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-dark-border dark:text-dark-text2 dark:hover:bg-dark-bg3"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-rose-700 disabled:opacity-50"
           aria-busy={loading}>
            {(
              <Trash2 size={13} />
            )}
            {loading ? "Deleting..." : "Delete Task"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
