/** "Edit priorities" for one board: its own names, colours and icons. Each sits on one
 *  of the four real levels, so Task Sheet, sorting and work orders keep working. */
import { createPortal } from "react-dom";
import { useState, type DragEvent } from "react";
import { GripVertical, Plus, Trash2 } from "lucide-react";
import { newClientId, PRIORITY_BASES, type BoardPriority, type PriorityBase } from "./model";
import { useEscapeLayer } from "./escape";
import { BoardIconButton } from "./BoardIcons";
import { PRIORITY_COLOR } from "./ui";

export const defaultPriorities = (): BoardPriority[] =>
  PRIORITY_BASES.map((base) => ({ id: newClientId("pr-"), name: base, base, color: PRIORITY_COLOR[base], icon: null }));

export function PriorityEditor({ title, initial, isCustom, onApply, onClose }: {
  title: string; initial: BoardPriority[]; isCustom: boolean;
  /** An empty array puts the board back on the default four. */
  onApply: (priorities: BoardPriority[]) => Promise<boolean>;
  onClose: () => void;
}) {
  const [rows, setRows] = useState(initial);
  const [dragId, setDragId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEscapeLayer(onClose, true);

  const patchRow = (id: string, changes: Partial<BoardPriority>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...changes } : r)));
  const add = () => setRows((all) => [...all, { id: newClientId("pr-"), name: "", base: "Medium", color: PRIORITY_COLOR.Medium, icon: null }]);
  const dropOn = (event: DragEvent, beforeId: string) => {
    event.preventDefault();
    if (!dragId || dragId === beforeId) return;
    setRows((all) => {
      const moving = all.find((r) => r.id === dragId)!;
      const rest = all.filter((r) => r.id !== dragId);
      rest.splice(rest.findIndex((r) => r.id === beforeId), 0, moving);
      return rest;
    });
    setDragId(null);
  };

  const names = rows.map((r) => r.name.trim().toLowerCase());
  const problem = names.some((n) => !n) ? "Every priority needs a name"
    : new Set(names).size !== names.length ? "Two priorities have the same name" : null;
  const apply = async (next: BoardPriority[]) => {
    setBusy(true);
    const ok = await onApply(next.map((r) => ({ ...r, name: r.name.trim() })));
    setBusy(false);
    if (ok) onClose();
  };

  // Portalled like the task pop-up, so it opens above it (the page's own layer sits under the pop-up).
  return createPortal(
    <div className="tm-e tm-modal" style={{ left: "var(--tdo-sidebar-w, 60px)", zIndex: 120 }}>
      <div className="tm-mback" onClick={onClose} aria-hidden />
      <div role="dialog" aria-modal="true" aria-label={title} className="tm-mpanel flex max-h-[90vh] w-[min(520px,100%)] flex-col p-5">
        <h2 className="tm-head-font text-xs">{title}</h2>
        <p className="mb-3 mt-1 text-xs text-dark-text2">Name, colour and icon are only for this board. "Counts as" links a priority to a level that Task Sheet and sorting use; pick No level for one of your own.</p>
        <div className="mb-1.5 grid grid-cols-[1fr_118px_28px] gap-2 pl-[54px] text-[12px] font-medium text-dark-text2">
          <span>Priority</span><span>Counts as</span><span className="sr-only">Delete</span>
        </div>
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
          {rows.map((row) => (
            <div key={row.id} draggable onDragStart={() => setDragId(row.id)} onDragEnd={() => setDragId(null)}
              onDragOver={(e) => e.preventDefault()} onDrop={(e) => dropOn(e, row.id)}
              className={`flex items-center gap-2 rounded-md border border-dark-border bg-dark-bg2 px-2 py-1 ${dragId === row.id ? "opacity-50" : ""}`}>
              <GripVertical size={14} className="shrink-0 cursor-grab text-dark-text3" aria-hidden />
              <BoardIconButton name={row.name || "this priority"} icon={row.icon ?? "Flag"} color={row.color}
                onChange={(icon, color) => patchRow(row.id, { icon: icon === "Flag" ? null : icon, color: color ?? (row.base ? PRIORITY_COLOR[row.base] : "#87909E") })} />
              <input value={row.name} maxLength={40} placeholder="Priority name" aria-label="Priority name" autoFocus={!row.name}
                onChange={(e) => patchRow(row.id, { name: e.target.value })}
                className="h-7 min-w-0 flex-1 bg-transparent text-xs text-dark-text outline-none" />
              <select value={row.base ?? ""} aria-label={`Level for ${row.name || "this priority"}`}
                onChange={(e) => patchRow(row.id, { base: (e.target.value || null) as PriorityBase | null })}
                className="h-7 w-[118px] cursor-pointer rounded-md border border-dark-border bg-dark-bg2 px-1 text-[12px] text-dark-text2 outline-none">
                {PRIORITY_BASES.map((b) => <option key={b} value={b}>{b}</option>)}
                <option value="">No level</option>
              </select>
              <button type="button" className="tm-ibtn sm" aria-label={`Delete ${row.name || "this priority"}`}
                onClick={() => setRows((all) => all.filter((r) => r.id !== row.id))}><Trash2 size={14} /></button>
            </div>
          ))}
          <button type="button" className="tm-btn ghost sm w-full" onClick={add}><Plus size={14} />Add priority</button>
        </div>
        {problem && <p role="alert" className="tm-fielderr mt-3">{problem}</p>}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {isCustom && <button type="button" className="tm-btn ghost mr-auto" disabled={busy} onClick={() => void apply([])}>Use default priorities</button>}
          <button type="button" className="tm-btn ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="tm-btn" disabled={busy || Boolean(problem)} onClick={() => void apply(rows)}>{busy ? "Saving…" : "Apply changes"}</button>
        </div>
      </div>
    </div>
  , document.body);
}
