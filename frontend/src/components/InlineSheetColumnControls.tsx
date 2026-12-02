import { useEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties, type ThHTMLAttributes } from "react";
import { Plus, Trash2 } from "lucide-react";

export type InlineColumnIdentity = {
  name?: string;
  letter?: string;
  col_index?: number;
  id?: number;
};

type AddColumnHeaderProps = {
  canEdit: boolean;
  onAdd: (name: string) => Promise<void>;
  onError?: (message: string) => void;
  onStart?: () => void;
  thClassName?: string;
  inputClassName?: string;
  sourceKey?: string | number;
};

export function AddColumnHeader({
  canEdit,
  onAdd,
  onError,
  onStart,
  thClassName = "px-3 py-2 text-right whitespace-nowrap",
  inputClassName = "w-40 rounded-md border border-dark-accent/70 bg-dark-bg3 px-2 py-1 text-[10px] font-semibold normal-case text-dark-text outline-none focus:border-indigo-400 disabled:opacity-60",
  sourceKey,
}: AddColumnHeaderProps) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const mountedRef = useRef(false);
  const requestRef = useRef(0);
  const scope = useMemo(() => ({ canEdit }), [canEdit, sourceKey]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const editorScopeRef = useRef<typeof scope | null>(null);
  const canUseNow = () => mountedRef.current && scope.canEdit && scopeRef.current === scope;
  const addingHere = adding && editorScopeRef.current === scope;
  const savingHere = saving && editorScopeRef.current === scope;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; requestRef.current += 1; };
  }, []);
  useEffect(() => {
    requestRef.current += 1;
    savingRef.current = false;
    editorScopeRef.current = null;
    setAdding(false);
    setName("");
    setSaving(false);
  }, [scope]);

  const cancel = () => {
    if (!canUseNow()) return;
    requestRef.current += 1;
    savingRef.current = false;
    editorScopeRef.current = null;
    setSaving(false);
    setAdding(false);
    setName("");
  };

  const save = async () => {
    if (!canUseNow() || editorScopeRef.current !== scope) return;
    const trimmed = name.trim();
    if (!trimmed) {
      cancel();
      return;
    }
    if (savingRef.current) return;

    const request = ++requestRef.current;
    const canContinue = () => canUseNow() && requestRef.current === request;
    savingRef.current = true;
    setSaving(true);
    try {
      await onAdd(trimmed);
      if (!canContinue()) return;
      cancel();
    } catch (err: any) {
      if (canContinue()) onError?.(err?.message || "Failed to add column.");
    } finally {
      if (canContinue()) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  };

  return (
    /* `w-0` when collapsed, NOT `w-12`.
     *
     * A 48px column here was the last thing on the sheet, so it ate 48px of
     * width that the nine real columns needed — and it stayed on screen, which
     * is the opposite of what it should do: adding a column is a rare act, and
     * it was permanently occupying space that Register Date needed.
     *
     * At zero width the nine data columns fill the viewport exactly, and the
     * button is drawn ABSOLUTELY, just past the table's right edge. An
     * out-of-flow element still creates scrollable overflow, so the control is
     * reached by scrolling right — present, but not in the way. While the name
     * input is open the cell takes real width again, because then it IS the
     * thing being used. */
    <th className={`${thClassName} ${addingHere ? "min-w-44" : "relative w-0 !p-0"}`}>
      {canEdit && (
        savingHere ? (
          <div className="flex items-center justify-end gap-2 text-[10px] font-semibold normal-case text-dark-text2">
            <span className="max-w-32 truncate">{name.trim() || "New column"}</span>
            <span role="status" aria-live="polite" aria-busy="true">Saving…</span>
          </div>
        ) : addingHere ? (
          <input
            autoFocus
            value={name}
            onChange={(event) => { if (canUseNow()) setName(event.target.value); }}
            onBlur={save}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                save();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                cancel();
              }
            }}
            disabled={saving}
            placeholder="Column name"
            className={inputClassName}
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              if (!canUseNow()) return;
              onStart?.();
              if (!canUseNow()) return;
              editorScopeRef.current = scope;
              setAdding(true);
            }}
            /* Absolutely placed at the cell's own left edge — which, because the
               cell has no width, IS the table's right edge. The control
               therefore paints just outside the sheet and is reached by
               scrolling right, rather than occupying a column of its own. */
            className="absolute left-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md border border-dark-accent bg-dark-bg3 text-dark-accent transition-colors duration-150 hover:bg-dark-accent/10"
            title="Add column"
            aria-label="Add column"
          >
            <Plus size={14} />
          </button>
        )
      )}
    </th>
  );
}

type DeletableColumnHeaderProps<TColumn> = Omit<ThHTMLAttributes<HTMLTableCellElement>, "onClick" | "children"> & {
  column: TColumn;
  canDelete: boolean;
  isDeleting?: boolean;
  deleteDisabled?: boolean;
  onDelete: (column: TColumn) => void;
  className?: string;
  style?: CSSProperties;
  label?: string;
  onClick?: () => void;
  children?: ReactNode;
};

export function DeletableColumnHeader<TColumn>({
  column,
  canDelete,
  isDeleting = false,
  deleteDisabled = false,
  onDelete,
  className = "group px-3 py-2 text-left text-[10px] uppercase tracking-wide text-dark-text3 min-w-32",
  label,
  style,
  onClick,
  children,
  ...headerProps
}: DeletableColumnHeaderProps<TColumn>) {
  const identity = column as InlineColumnIdentity;
  const header = label || identity.name || identity.letter || `Column ${Number(identity.col_index ?? identity.id ?? 0) + 1}`;

  return (
    <th {...headerProps} className={className} style={style} title={header} onClick={onClick}>
      <div className="flex items-center justify-between gap-2">
        {children ?? <span className="line-clamp-2">{header}</span>}
        {canDelete && (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onDelete(column);
            }}
            disabled={isDeleting || deleteDisabled}
            className="shrink-0 rounded p-0.5 text-dark-text3 opacity-0 transition-opacity hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40 group-hover:opacity-100"
            title={`Delete ${header}`}
          >
            <Trash2 size={10} />
          </button>
        )}
      </div>
    </th>
  );
}
