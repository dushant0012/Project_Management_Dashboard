import { useId, useRef, useState } from "react";
import { CheckCircle2, ClipboardCopy, Copy, ExternalLink, Link2, Trash2 } from "lucide-react";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { DuplicateForm } from "../task_management/DuplicateForm";
import { type MenuItem } from "../task_management/RowMenu";

export function recordMenu({ onOpen, onDuplicate, onCopyLink, onCopyId, onDelete }: {
  onOpen: () => void;
  onDuplicate?: () => void;
  onCopyLink?: (() => void) | null;
  onCopyId?: () => void;
  onDelete?: () => void;
}): MenuItem[] {
  return [
    { label: "Open", icon: <ExternalLink size={14} />, onSelect: onOpen },
    { separator: true },
    ...(onDuplicate ? [{ label: "Duplicate", icon: <Copy size={14} />, onSelect: onDuplicate }] : []),
    ...(onCopyLink !== undefined ? [{ label: "Copy link", icon: <Link2 size={14} />, disabled: !onCopyLink,
      hint: "This row has no URL", onSelect: onCopyLink ?? (() => {}) }] : []),
    { label: "Copy ID", icon: <ClipboardCopy size={14} />, disabled: !onCopyId, hint: "This row has no sheet ID", onSelect: onCopyId ?? (() => {}) },
    ...(onDelete ? [{ separator: true } as const, { label: "Delete", icon: <Trash2 size={14} />, danger: true, onSelect: onDelete }] : []),
  ];
}

export async function copyRecordValue(value: string, label: "ID" | "Link", show: (message: string, tone?: "ok" | "error") => void) {
  try {
    await navigator.clipboard.writeText(value);
    show(`${label} copied`);
  } catch {
    show(`Couldn’t copy the ${label === "ID" ? "ID" : "link"}`, "error");
  }
}

export function RecordDuplicateDialog({ section, name, maxLength = 300, detail, onClose, onDuplicate }: {
  section: string;
  name: string;
  maxLength?: number;
  detail?: string;
  onClose: () => void;
  onDuplicate: (name: string, requestId: string) => Promise<void>;
}) {
  const id = useId();
  const [value, setValue] = useState(`${name.slice(0, maxLength - 7)} (copy)`);
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function submit() {
    if (pending.current || !value.trim()) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await onDuplicate(value.trim(), requestId);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not duplicate this entry.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <DuplicateForm title={section === "People" ? "Duplicate person" : "Duplicate entry"} busy={busy}
      canSubmit={Boolean(value.trim())} onCancel={onClose} onSubmit={() => void submit()}>
      <label className="tm-dup-label" htmlFor={id}>New name</label>
      <div className="tm-dup-field">
        <CheckCircle2 size={15} aria-hidden />
        <input id={id} data-dialog-focus autoComplete="off" value={value} maxLength={maxLength} disabled={busy} onChange={event => setValue(event.target.value)} />
      </div>
      <p className="tm-dup-label">Worksheet</p>
      <p className="tm-dup-field">{section}</p>
      {detail && <p className="tm-dup-hint">{detail}</p>}
      {error && <p role="alert" className="tm-fielderr mt-3">{error}</p>}
    </DuplicateForm>
  );
}

export function RecordDeleteDialog({ detail, onClose, onDelete }: { detail: string; onClose: () => void; onDelete: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function remove() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await onDelete();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete this entry.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <ConfirmDialog open title="Delete this entry?" detail={<>{detail}{error && <span role="alert" className="tm-fielderr mt-2 block">{error}</span>}</>}
    confirmLabel="Delete" cancelLabel="Cancel" confirmVariant="solid" size="md" busy={busy}
    onConfirm={() => void remove()} onCancel={() => { if (!pending.current) onClose(); }} />;
}
