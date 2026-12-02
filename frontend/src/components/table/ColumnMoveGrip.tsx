import { useEffect, useState, type DragEvent, type ReactNode } from "react";
import { GripVertical } from "lucide-react";
import { PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";

/** Table-local selection shared by native, Products, and custom-column headers. */
export function useColumnMoveSelection() {
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setSelected(null); };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [selected]);
  return [selected, setSelected] as const;
}

/** Select one grip, then another to swap; drag the same control to move. */
export function ColumnMoveGrip({ columnKey, label, selected, onSelect, onSwap, onDragStart }: {
  columnKey: string; label: string; selected: string | null;
  onSelect: (key: string | null) => void; onSwap: (source: string, target: string) => void;
  onDragStart: (event: DragEvent<HTMLSpanElement>) => void;
}) {
  const activate = () => {
    if (selected && selected !== columnKey) { onSwap(selected, columnKey); onSelect(null); }
    else onSelect(selected === columnKey ? null : columnKey);
  };
  return <span data-column-move-grip draggable role="button" tabIndex={0}
    aria-label={`Move or swap ${label} column`} aria-pressed={selected === columnKey}
    title="Drag to move; click two grips to swap; Escape cancels"
    className={`inline-flex shrink-0 cursor-grab items-center rounded p-0.5 ${selected === columnKey ? "bg-indigo-500/20 text-indigo-500 ring-2 ring-indigo-400" : "text-dark-text3 hover:text-indigo-500"}`}
    onPointerDown={event => event.stopPropagation()}
    onClick={event => { event.preventDefault(); event.stopPropagation(); activate(); }}
    onKeyDown={event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); activate(); }
      else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onSelect(null); }
    }}
    onDragStart={event => { event.stopPropagation(); onSelect(null); onDragStart(event); }}>
    <GripVertical size={11} aria-hidden="true" />
  </span>;
}

/** One pill owns the grip, palette, label, and existing sorting/filter controls. */
export function ColumnHeaderPill({ grip, children }: { grip?: ReactNode; children: ReactNode }) {
  return <span data-shared-column-header-pill className={`${PRODUCT_TABLE_HEADER_PILL} shared-column-header-pill flex-nowrap`}>
    {grip}<span data-column-header-label className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap">{typeof children === "string" || typeof children === "number" ? <span className="min-w-0 truncate" title={String(children)}>{children}</span> : children}</span>
  </span>;
}

/** Keep cross marks red even when the header has its own text colour. */
export function ColumnHeaderEmoji({ emoji }: { emoji: string }) {
  return <span data-column-emoji className="inline-flex shrink-0" style={/^[\u274c\u2715\u2716\u00d7]$/u.test(emoji) ? { color: "#ef4444" } : undefined}>{emoji}</span>;
}
