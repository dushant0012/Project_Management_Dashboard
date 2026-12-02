import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { OrdersToolbar } from "../orders/OrdersToolbar";
import { createPortal } from "react-dom";
import { CustomDropdown } from "../ui/CustomDropdown";
import type { FilterToolbarProps } from "../custom-pages/Filters";

export type TableToolbarControls = Pick<FilterToolbarProps, "updatedAt" | "pinned" | "columns" | "csvExport" | "actions">;
type RenderToolbar = (controls: TableToolbarControls) => ReactNode;

type Workspace = {
  scope: string; selected: string; target: HTMLDivElement | null;
  register: (id: string, label: string) => () => void;
  renderToolbar?: RenderToolbar;
};
const Context = createContext<Workspace | null>(null);

/** Mounted tables register themselves so one top toolbar can target any table in a report. */
export function TableControlsWorkspace({ scope, children, renderToolbar, toolbarTarget }: { scope: string; children: ReactNode; renderToolbar?: RenderToolbar; toolbarTarget?: HTMLDivElement | null }) {
  const [tables, setTables] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState("");
  const [localTarget, setTarget] = useState<HTMLDivElement | null>(null);
  const target = toolbarTarget === undefined ? localTarget : toolbarTarget;
  const register = useCallback((id: string, label: string) => {
    setTables(previous => previous[id] === label ? previous : { ...previous, [id]: label });
    return () => setTables(previous => { const next = { ...previous }; delete next[id]; return next; });
  }, []);
  const selected = tables[picked] ? picked : Object.keys(tables)[0] || "";
  const context = useMemo(() => ({ scope, selected, target, register, renderToolbar }), [scope, selected, target, register, renderToolbar]);
  return <Context.Provider value={context}>
    {toolbarTarget === undefined ? <OrdersToolbar><div ref={setTarget} className="flex min-w-0 flex-wrap items-center gap-2">
      {!selected && renderToolbar?.({})}
    </div></OrdersToolbar> : target && !selected && createPortal(renderToolbar?.({}), target)}
    {Object.keys(tables).length > 1 && <div className="mb-3 flex min-w-0 items-center justify-start"><CustomDropdown ariaLabel="Table controls target" value={selected} onChange={setPicked} options={Object.entries(tables).map(([value, label]) => ({ value, label }))} className="min-w-[160px] max-w-[260px]" portal matchTriggerWidth /></div>}
    {children}
  </Context.Provider>;
}
export function useTableControlsTarget(id: string, label: string) {
  const workspace = useContext(Context);
  const register = workspace?.register;
  useLayoutEffect(() => id ? register?.(id, label) : undefined, [register, id, label]);
  return { scope: workspace ? `${workspace.scope}.${id}` : id, target: workspace?.target, selected: !workspace || workspace.selected === id, standalone: !workspace, renderToolbar: workspace?.renderToolbar };
}
