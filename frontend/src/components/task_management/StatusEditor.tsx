/** "Edit statuses" for one board, like ClickUp: its own columns, each in a group
 *  (Not started / Active / Done). Drag a row, or use its dropdown, to change group. */
import { createPortal } from "react-dom";
import { useState, type DragEvent } from "react";
import { GripVertical, Plus, Trash2 } from "lucide-react";
import { newClientId, type BoardStatus, type StatusGroup } from "./model";
import { useEscapeLayer } from "./escape";
import { BoardIconButton } from "./BoardIcons";

const GROUPS: { key: StatusGroup; label: string; color: string }[] = [
  { key: "not_started", label: "Not started", color: "#87909E" },
  { key: "active", label: "Active", color: "#4466FF" },
  { key: "done", label: "Done", color: "#00B884" },
];

export function StatusEditor({ title, initial, isCustom, onApply, onClose }: {
  title: string; initial: BoardStatus[]; isCustom: boolean;
  /** null puts the board back on the default columns; [] leaves it with none. */
  onApply: (statuses: BoardStatus[] | null) => Promise<boolean>;
  onClose: () => void;
}) {
  const [rows, setRows] = useState(initial);
  const [dragId, setDragId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEscapeLayer(onClose, true);

  const patchRow = (id: string, changes: Partial<BoardStatus>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...changes } : r)));
  const add = (group: StatusGroup, color: string) => setRows((all) => {
    const row: BoardStatus = { id: newClientId("st-"), name: "", group, color };
    const last = all.map((r) => r.group).lastIndexOf(group);
    return last < 0 ? [...all, row] : [...all.slice(0, last + 1), row, ...all.slice(last + 1)];
  });
  // Moving a row into another group drops what it meant in the old one (Blocked, In review).
  const dropOn = (event: DragEvent, group: StatusGroup, beforeId: string | null) => {
    event.preventDefault();
    event.stopPropagation();
    if (!dragId) return;
    setRows((all) => {
      const moving = all.find((r) => r.id === dragId);
      if (!moving || beforeId === dragId) return all;
      const rest = all.filter((r) => r.id !== dragId);
      const moved = moving.group === group ? moving : { ...moving, group, base: undefined };
      const before = beforeId ? rest.findIndex((r) => r.id === beforeId) : rest.map((r) => r.group).lastIndexOf(group) + 1;
      rest.splice(before < 0 || (!beforeId && before === 0) ? rest.length : before, 0, moved);
      return rest;
    });
    setDragId(null);
  };

  const names = rows.map((r) => r.name.trim().toLowerCase());
  // Any set of columns works, even none (a board starts empty); only the names must be there and differ.
  const problem = names.some((n) => !n) ? "Every status needs a name"
    : new Set(names).size !== names.length ? "Two statuses have the same name" : null;
  const apply = async (next: BoardStatus[] | null) => {
    setBusy(true);
    // Columns read left to right in group order, whichever way the rows were moved here.
    const rank = (r: BoardStatus) => GROUPS.findIndex((g) => g.key === r.group);
    const ok = await onApply(next && [...next].sort((a, b) => rank(a) - rank(b)).map((r) => ({ ...r, name: r.name.trim() })));
    setBusy(false);
    if (ok) onClose();
  };

  // Portalled like the task pop-up, so it opens above it (the page's own layer sits under the pop-up).
  return createPortal(
    <div className="tm-e tm-modal" style={{ left: "var(--tdo-sidebar-w, 60px)", zIndex: 120 }}>
      <div className="tm-mback" onClick={onClose} aria-hidden />
      <div role="dialog" aria-modal="true" aria-label={title} className="tm-mpanel flex max-h-[90vh] w-[min(480px,100%)] flex-col p-5">
        <h2 className="tm-head-font mb-3 text-xs">{title}</h2>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
          {GROUPS.map((group) => (
            <section key={group.key} onDragOver={(e) => e.preventDefault()} onDrop={(e) => dropOn(e, group.key, null)}>
              <div className="mb-1.5 text-[12px] font-medium text-dark-text2">{group.label}</div>
              <div className="space-y-1.5">
                {rows.filter((r) => r.group === group.key).map((row) => (
                  <div key={row.id} draggable onDragStart={() => setDragId(row.id)} onDragEnd={() => setDragId(null)}
                    onDragOver={(e) => e.preventDefault()} onDrop={(e) => dropOn(e, group.key, row.id)}
                    className={`flex items-center gap-2 rounded-md border border-dark-border bg-dark-bg2 px-2 py-1 ${dragId === row.id ? "opacity-50" : ""}`}>
                    <GripVertical size={14} className="shrink-0 cursor-grab text-dark-text3" aria-hidden />
                    <BoardIconButton name={row.name || "this status"} icon={row.icon} color={row.color}
                      onChange={(icon, color) => patchRow(row.id, { icon, color: color ?? GROUPS.find((g) => g.key === row.group)!.color })} />
                    <input value={row.name} maxLength={40} placeholder="Status name" aria-label="Status name" autoFocus={!row.name}
                      onChange={(e) => patchRow(row.id, { name: e.target.value })}
                      className="h-7 min-w-0 flex-1 bg-transparent text-xs text-dark-text outline-none" />
                    <select value={row.group} aria-label={`Group for ${row.name || "this status"}`}
                      onChange={(e) => patchRow(row.id, { group: e.target.value as StatusGroup, base: undefined })}
                      className="h-7 rounded border border-dark-border bg-dark-bg2 px-1 text-[12px] text-dark-text2 outline-none">
                      {GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
                    </select>
                    <button type="button" className="tm-ibtn sm" aria-label={`Delete ${row.name || "this status"}`}
                      onClick={() => setRows((all) => all.filter((r) => r.id !== row.id))}><Trash2 size={14} /></button>
                  </div>
                ))}
                <button type="button" className="tm-btn ghost sm w-full" onClick={() => add(group.key, group.color)}><Plus size={14} />Add status</button>
              </div>
            </section>
          ))}
        </div>
        {problem && <p role="alert" className="tm-fielderr mt-3">{problem}</p>}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {isCustom && <button type="button" className="tm-btn ghost mr-auto" disabled={busy} onClick={() => void apply(null)}>Use default statuses</button>}
          <button type="button" className="tm-btn ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="tm-btn" disabled={busy || Boolean(problem)} onClick={() => void apply(rows)}>{busy ? "Saving…" : "Apply changes"}</button>
        </div>
      </div>
    </div>
  , document.body);
}
