import { Pencil, Plus, Trash2 } from "lucide-react";

interface BoardActionButtonProps {
  label: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
}

export function BoardAddButton({ label, title = label, onClick, disabled }: BoardActionButtonProps) {
  return (
    <button type="button" className="tm-ibtn sm" aria-label={label} title={title} disabled={disabled} onClick={onClick}>
      <Plus size={15} aria-hidden />
    </button>
  );
}

export function BoardDeleteButton({ label, onClick }: BoardActionButtonProps) {
  return <button type="button" className="tm-ibtn sm" aria-label={label} title={label} onClick={onClick}>
    <Trash2 size={14} aria-hidden />
  </button>;
}

export function BoardEditButton({ label, title = label, onClick, disabled, className = "" }: BoardActionButtonProps & { className?: string }) {
  return (
    <button type="button" className={className ? `tm-kact ${className}` : "tm-kact"} aria-label={label} title={title} disabled={disabled}
      onClick={event => { event.stopPropagation(); onClick(); }}>
      <Pencil size={13} aria-hidden />
    </button>
  );
}
