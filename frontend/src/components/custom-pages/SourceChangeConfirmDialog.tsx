import { Database } from "lucide-react";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";

type SourceChangeConfirmDialogProps = {
  open: boolean;
  currentSource: string;
  nextSource: string;
  onConfirm: () => void;
  onCancel: () => void;
};

export function SourceChangeConfirmDialog({
  open,
  currentSource,
  nextSource,
  onConfirm,
  onCancel,
}: SourceChangeConfirmDialogProps) {
  return (
    <ConfirmDialog
      open={open}
      title="Change this page's data source?"
      detail={(
        <span className="block text-left">
          <span className="mb-3 flex items-center justify-center gap-2 text-[11px] font-bold text-dark-text">
            <span className="max-w-[130px] truncate rounded-md border border-dark-border bg-dark-bg3 px-2 py-1">{currentSource}</span>
            <span aria-hidden className="text-dark-text3">→</span>
            <span className="max-w-[130px] truncate rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-1 text-indigo-300">{nextSource}</span>
          </span>
          Current records, connections, row notes, and source-specific tab settings will be replaced. The page link and selected template will stay the same.
        </span>
      )}
      icon={<Database size={18} />}
      confirmLabel="Change source"
      cancelLabel="Keep current"
      confirmVariant="solid"
      size="md"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
