import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import { request } from "../../lib/api";
import { ColumnPill } from "../ColumnPill";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { PanelRowWorkspaceModal } from "./PanelRowWorkspaceModal";

type PanelColumn = { id: number; label: string; type: "text" | "date" | "dropdown"; options: string[] };
type PanelData = { columns: PanelColumn[]; values: Record<string, Record<string, string>>; can_edit: boolean };
type SelectedRow = { id: string; row: Record<string, string>; rows: Array<Record<string, string>>; headers: string[] };

const text = (node: Element | null) => (node?.textContent || "").replace(/\s+/g, " ").trim();
const rowKey = (panelKey: string, values: string[]) => {
  let hash = 2166136261;
  const source = `${panelKey}|${values.join("|")}`;
  for (let index = 0; index < source.length; index += 1) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return `row-${(hash >>> 0).toString(36)}`;
};

/**
 * Opt-in bridge for established dashboard tables. It leaves their rendering and
 * data fetching intact, then adds the shared column/row workspace behavior.
 */
export function LegacyTableCustomizationAdapter({ panelKey, contextLabel, canCustomize, enabled = true, openRowModal = true, toolbarTargetId, children }: {
  panelKey: string;
  contextLabel: string;
  canCustomize: boolean;
  enabled?: boolean;
  openRowModal?: boolean;
  toolbarTargetId?: string;
  children: React.ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<PanelData>({ columns: [], values: {}, can_edit: false });
  const [selected, setSelected] = useState<SelectedRow | null>(null);
  const [modalHost, setModalHost] = useState<HTMLElement | null>(null);
  const [modalTabsHost, setModalTabsHost] = useState<HTMLElement | null>(null);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [columnName, setColumnName] = useState("");
  const [columnType, setColumnType] = useState<"text" | "date" | "dropdown">("text");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [hasTable, setHasTable] = useState(false);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLElement | null>(null);
  const addColumnAnchor = useRef<HTMLButtonElement>(null);

  const loadPanel = useCallback(async () => {
    setPanel(await request<PanelData>(`/panel-columns/${encodeURIComponent(panelKey)}`));
  }, [panelKey]);
  useEffect(() => { void loadPanel().catch(() => undefined); }, [loadPanel]);

  useEffect(() => {
    if (!toolbarTargetId) { setToolbarTarget(null); return; }
    const findTarget = () => {
      const next = document.getElementById(toolbarTargetId);
      setToolbarTarget(current => current === next ? current : next);
    };
    findTarget();
    const observer = new MutationObserver(findTarget);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [toolbarTargetId, panelKey]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    const enhance = () => {
      const tables = Array.from(root.querySelectorAll<HTMLTableElement>("table")).filter(table => !table.closest("[role='dialog']") && !table.dataset.panelColumnsManaged);
      setHasTable(tables.length > 0);
      tables.forEach((table, tableIndex) => {
      const headerRow = table.tHead?.rows[0];
      if (!headerRow) return;
      const storageKey = `tdo.table-layout.${panelKey}.${tableIndex}`;
      const widths: Record<string, number> = JSON.parse(localStorage.getItem(`${storageKey}.widths`) || "{}");
      const savedOrder: string[] = JSON.parse(localStorage.getItem(`${storageKey}.order`) || "[]");
      if (savedOrder.length) {
        const rank = new Map(savedOrder.map((key, index) => [key, index]));
        const current = Array.from(headerRow.cells).map((header, index) => ({ header, index, key: header.dataset.workspaceColumn || text(header) || `column-${index}` }));
        const ordered = [...current].sort((left, right) => (rank.get(left.key) ?? 10_000 + left.index) - (rank.get(right.key) ?? 10_000 + right.index));
        if (ordered.some((item, index) => item.header !== current[index]?.header)) {
          Array.from(table.rows).forEach(row => {
            const cells = Array.from(row.cells);
            ordered.forEach(item => { const cell = cells[item.index]; if (cell) row.appendChild(cell); });
          });
          Array.from(table.querySelectorAll("colgroup")).forEach(group => {
            const columns = Array.from(group.children);
            ordered.forEach(item => { const column = columns[item.index]; if (column) group.appendChild(column); });
          });
        }
      }
      const applyColumnWidth = (columnIndex: number, width: number) => {
        const pixels = Math.max(80, Math.round(width));
        table.style.tableLayout = "fixed";
        Array.from(table.rows).forEach(row => {
          const cell = row.cells[columnIndex] as HTMLElement | undefined;
          if (!cell) return;
          cell.style.width = `${pixels}px`;
          cell.style.minWidth = `${pixels}px`;
          cell.style.maxWidth = `${pixels}px`;
        });
        table.querySelectorAll("colgroup").forEach(group => {
          const column = group.children[columnIndex] as HTMLElement | undefined;
          if (!column) return;
          column.style.width = `${pixels}px`;
          column.style.minWidth = `${pixels}px`;
        });
      };
      const lockTableWidth = () => {
        const total = Array.from(headerRow.cells).reduce((sum, cell) => sum + Math.max(80, cell.getBoundingClientRect().width), 0);
        table.style.width = `${Math.round(total)}px`;
        table.style.minWidth = `${Math.round(total)}px`;
        table.style.maxWidth = "none";
      };
      Array.from(headerRow.cells).forEach((header, index) => {
        const key = text(header) || `column-${index}`;
        header.dataset.workspaceColumn = key;
        header.style.position = "relative";
        if (widths[key]) {
          applyColumnWidth(Array.from(headerRow.cells).indexOf(header), widths[key]);
        }
        if (header.dataset.workspaceInteractive === panelKey) return;
        header.dataset.workspaceInteractive = panelKey;
        header.draggable = true;
        const grip = document.createElement("span");
        grip.dataset.workspaceResizeGrip = "true";
        grip.setAttribute("role", "separator");
        grip.setAttribute("aria-label", `Resize ${key} column`);
        grip.draggable = false;
        grip.className = "group absolute right-0 top-0 z-20 flex h-full w-3 touch-none cursor-col-resize select-none items-center justify-center";
        grip.innerHTML = '<span class="block h-5 w-px rounded bg-dark-border group-hover:bg-dark-accent"></span>';
        grip.title = "Drag to resize column";
        grip.addEventListener("pointerdown", event => {
          event.preventDefault(); event.stopPropagation();
          grip.setPointerCapture?.(event.pointerId);
          const liveHeaders = Array.from(headerRow.cells);
          liveHeaders.forEach((cell, cellIndex) => applyColumnWidth(cellIndex, cell.getBoundingClientRect().width));
          lockTableWidth();
          const columnIndex = liveHeaders.indexOf(header);
          const startX = event.clientX; const startWidth = header.getBoundingClientRect().width;
          const move = (moveEvent: PointerEvent) => {
            const width = Math.max(80, Math.round(startWidth + moveEvent.clientX - startX));
            applyColumnWidth(columnIndex, width);
            lockTableWidth();
          };
          const up = () => {
            window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
            widths[key] = Math.max(80, Math.round(header.getBoundingClientRect().width));
            localStorage.setItem(`${storageKey}.widths`, JSON.stringify(widths));
          };
          window.addEventListener("pointermove", move); window.addEventListener("pointerup", up, { once: true });
        });
        header.appendChild(grip);
        header.addEventListener("dragstart", event => event.dataTransfer?.setData("text/plain", String(Array.from(headerRow.cells).indexOf(header))));
        header.addEventListener("dragover", event => event.preventDefault());
        header.addEventListener("drop", event => {
          event.preventDefault();
          const from = Number(event.dataTransfer?.getData("text/plain"));
          const to = Array.from(headerRow.cells).indexOf(header);
          if (!Number.isInteger(from) || from === to || from < 0) return;
          Array.from(table.rows).forEach(row => {
            const cells = Array.from(row.cells); const moving = cells[from];
            if (!moving) return;
            if (from < to) row.insertBefore(moving, cells[to]?.nextSibling || null);
            else row.insertBefore(moving, cells[to] || null);
          });
          table.querySelectorAll("colgroup").forEach(group => {
            const columns = Array.from(group.children); const moving = columns[from];
            if (!moving) return;
            if (from < to) group.insertBefore(moving, columns[to]?.nextSibling || null);
            else group.insertBefore(moving, columns[to] || null);
          });
          localStorage.setItem(`${storageKey}.order`, JSON.stringify(Array.from(headerRow.cells).map((cell, cellIndex) => cell.dataset.workspaceColumn || text(cell) || `column-${cellIndex}`)));
        });
      });
      if (Object.keys(widths).length) lockTableWidth();
      Array.from(table.tBodies).forEach(body => Array.from(body.rows).forEach(row => {
        row.classList.add("cursor-pointer");
        if (openRowModal && row.dataset.workspaceRowInteractive !== panelKey) row.addEventListener("click", event => {
          if ((event.target as HTMLElement).closest("button,a,input,select,textarea,[role=button]")) return;
          const overlaysBefore = new Set(document.querySelectorAll<HTMLElement>(".fixed.inset-0"));
          const headers = Array.from(headerRow.cells).map(cell => cell.dataset.workspaceColumn || text(cell));
          const tableRows = Array.from(body.rows).map(source => {
            const values = Array.from(source.cells).map(cell => text(cell));
            const id = source.dataset.workspaceRowId || rowKey(panelKey, values);
            return { _row_id: id, ...Object.fromEntries(headers.map((name, cellIndex) => [name, values[cellIndex] || ""])) };
          });
          const values = Array.from(row.cells).map(cell => text(cell));
          const id = row.dataset.workspaceRowId || rowKey(panelKey, values);
          const nextSelected = { id, headers, rows: tableRows, row: { _row_id: id, ...Object.fromEntries(headers.map((name, cellIndex) => [name, values[cellIndex] || ""])) } };
          window.setTimeout(() => {
            const newOverlay = Array.from(document.querySelectorAll<HTMLElement>(".fixed.inset-0")).find(element => !overlaysBefore.has(element));
            const dialog = Array.from(document.querySelectorAll<HTMLElement>("[role='dialog']")).filter(element => element.isConnected).at(-1);
            const shell = newOverlay || dialog;
            if (!shell) return;
            const host = (shell.firstElementChild instanceof HTMLElement ? shell.firstElementChild : shell);
            if (window.getComputedStyle(host).position === "static") host.style.position = "relative";
            setSelected(nextSelected); setModalHost(host); setWorkspaceOpen(false);
          }, 0);
        });
        if (openRowModal) row.dataset.workspaceRowInteractive = panelKey;
      }));
      });
    };
    enhance();
    const observer = new MutationObserver(enhance);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [enabled, openRowModal, panelKey]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("a[href]")) return;
      const row = target.closest<HTMLTableRowElement>("tbody tr");
      const table = row?.closest<HTMLTableElement>("table");
      const headerRow = table?.tHead?.rows[0];
      if (!row || !table || !headerRow || table.closest("[role='dialog']")) return;
      const detailModalsBefore = new Set(document.querySelectorAll<HTMLElement>("[data-row-detail-modal]"));
      const headers = Array.from(headerRow.cells).map((cell, index) => cell.dataset.workspaceColumn || text(cell) || `Column ${index + 1}`);
      const tableRows = Array.from(table.tBodies).flatMap(body => Array.from(body.rows)).map((source, index) => {
        const values = Array.from(source.cells).map(cell => text(cell));
        const id = source.dataset.workspaceRowId || rowKey(panelKey, values.length ? values : [String(index)]);
        return { _row_id: id, ...Object.fromEntries(headers.map((name, cellIndex) => [name, values[cellIndex] || ""])) };
      });
      const values = Array.from(row.cells).map(cell => text(cell));
      const id = row.dataset.workspaceRowId || rowKey(panelKey, values);
      const nextSelected = { id, headers, rows: tableRows, row: { _row_id: id, ...Object.fromEntries(headers.map((name, cellIndex) => [name, values[cellIndex] || ""])) } };
      window.setTimeout(() => {
        const shell = Array.from(document.querySelectorAll<HTMLElement>("[data-row-detail-modal]")).find(element => !detailModalsBefore.has(element));
        if (!shell) return;
        const host = shell.matches(".fixed.inset-0") && shell.firstElementChild instanceof HTMLElement ? shell.firstElementChild : shell;
        if (window.getComputedStyle(host).position === "static") host.style.position = "relative";
        setSelected(nextSelected);
        setModalHost(host);
        setModalTabsHost(host.querySelector<HTMLElement>("[data-row-modal-tabs]"));
        setWorkspaceOpen(false);
      }, 50);
    };
    root.addEventListener("click", handleClick, true);
    return () => root.removeEventListener("click", handleClick, true);
  }, [enabled, panelKey]);

  useEffect(() => {
    if (!modalHost) return;
    const observer = new MutationObserver(() => { if (!modalHost.isConnected) { setModalHost(null); setModalTabsHost(null); setSelected(null); setWorkspaceOpen(false); } });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [modalHost]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    const signature = panel.columns.map(column => column.id).join(",");
    const inject = () => Array.from(root.querySelectorAll<HTMLTableElement>("table")).filter(table => !table.closest("[role='dialog']") && !table.dataset.panelColumnsManaged).forEach(table => {
      const headerRow = table.tHead?.rows[0];
      const customHeaders = headerRow?.querySelectorAll("[data-workspace-custom='true']").length || 0;
      const customCellsComplete = Array.from(table.tBodies).every(body => Array.from(body.rows).every(row => row.querySelectorAll("[data-workspace-custom='true']").length === panel.columns.length));
      if (!headerRow || (table.dataset.workspacePanelVersion === signature && customHeaders === panel.columns.length && customCellsComplete)) return;
      table.dataset.workspacePanelVersion = signature;
      table.querySelectorAll("[data-workspace-custom='true']").forEach(node => node.remove());
      Array.from(table.tBodies).forEach(body => Array.from(body.rows).forEach(row => {
        const baseValues = Array.from(row.cells).map(cell => text(cell));
        row.dataset.workspaceRowId ||= rowKey(panelKey, baseValues);
      }));
      panel.columns.forEach(column => {
        table.querySelectorAll("colgroup").forEach(group => {
          const col = document.createElement("col");
          col.dataset.workspaceCustom = "true";
          col.style.width = "180px";
          group.appendChild(col);
        });
        const header = document.createElement("th");
        header.dataset.workspaceCustom = "true"; header.dataset.workspaceColumn = column.label;
        header.className = "px-3 py-3 text-left font-semibold"; header.textContent = column.label; header.style.position = "relative";
        header.title = "Custom database column"; headerRow.appendChild(header);
        Array.from(table.tBodies).forEach(body => Array.from(body.rows).forEach(row => {
          const cell = document.createElement("td");
          cell.dataset.workspaceCustom = "true"; cell.className = "px-3 py-3 text-dark-text2";
          const id = row.dataset.workspaceRowId || "";
          cell.textContent = panel.values[id]?.[String(column.id)] || "";
          cell.title = panel.can_edit ? "Double-click to edit" : cell.textContent;
          if (panel.can_edit) cell.addEventListener("dblclick", async event => {
            event.stopPropagation();
            const next = window.prompt(`Edit ${column.label}`, cell.textContent || "");
            if (next === null) return;
            await request(`/panel-columns/${encodeURIComponent(panelKey)}/${column.id}/value`, { method: "PUT", body: JSON.stringify({ row_key: id, value: next }) });
            cell.textContent = next;
          });
          row.appendChild(cell);
        }));
      });
    });
    inject();
    const observer = new MutationObserver(inject);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [enabled, panel, panelKey]);

  const addColumn = async () => {
    if (!columnName.trim()) return;
    setSaving(true); setError("");
    try {
      await request(`/panel-columns/${encodeURIComponent(panelKey)}`, { method: "POST", body: JSON.stringify({ label: columnName.trim(), type: columnType, options: [] }) });
      await loadPanel(); setAdding(false); setColumnName("");
      addColumnAnchor.current?.focus();
      window.dispatchEvent(new CustomEvent("tdo:panel-columns-changed", { detail: { panelKey } }));
    } catch (reason: any) { setError(reason?.message || "Could not add the column."); }
    finally { setSaving(false); }
  };

  const controls = enabled && hasTable && panel.can_edit ? <div className="ml-auto flex shrink-0 items-center justify-end gap-2">
      <button ref={addColumnAnchor} type="button" onClick={() => setAdding(open => !open)} aria-haspopup="dialog" aria-expanded={adding}
        className="cursor-pointer rounded-md transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-dark-accent">
        <ColumnPill label="Add column" tone="emerald" icon={<Plus size={12} />} />
      </button>
      {adding && <AnchoredPopover anchorRef={addColumnAnchor} width={288} onClose={() => { if (!saving) { setAdding(false); addColumnAnchor.current?.focus(); } }} className="rounded-md border border-dark-border2 bg-dark-bg2 p-3 shadow-xl">
        <form role="dialog" aria-label="Add column" className="space-y-3" onSubmit={event => { event.preventDefault(); void addColumn(); }}>
          <label className="block text-xs font-semibold text-dark-text2">Column name<input autoFocus required maxLength={120} value={columnName} disabled={saving} onChange={event => setColumnName(event.target.value)} className="mt-1 h-8 w-full min-w-0 rounded-md border border-dark-border bg-dark-bg3 px-2 text-xs text-dark-text outline-none focus:border-dark-accent focus-visible:ring-2 focus-visible:ring-dark-accent disabled:opacity-60" /></label>
          <label className="block text-xs font-semibold text-dark-text2">Type<select value={columnType} disabled={saving} onChange={event => setColumnType(event.target.value as typeof columnType)} className="mt-1 h-8 w-full min-w-0 rounded-md border border-dark-border bg-dark-bg3 px-2 text-xs text-dark-text outline-none focus:border-dark-accent focus-visible:ring-2 focus-visible:ring-dark-accent disabled:opacity-60"><option value="dropdown">Dropdown</option><option value="text">Text</option><option value="date">Date</option></select></label>
          {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
          <button type="submit" disabled={saving || !columnName.trim()} className="h-9 w-full cursor-pointer rounded-md border border-dark-border bg-dark-bg3 px-3 text-xs font-semibold text-dark-text transition-colors hover:border-dark-border2 focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-50">{saving ? "Creating…" : "Create column"}</button>
        </form>
      </AnchoredPopover>}
    </div> : null;
  const workspaceButton = <button type="button" onClick={() => setWorkspaceOpen(true)} className={modalTabsHost ? "shrink-0 border-b-2 border-transparent px-3 py-3 text-xs font-semibold text-emerald-600 hover:border-emerald-400 hover:text-emerald-500 dark:text-emerald-300" : "absolute right-14 top-4 z-[60] inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-400/50 bg-emerald-600 px-3 text-[10px] font-bold text-white shadow-lg hover:bg-emerald-500"}><Plus size={12} />New tab</button>;

  return <div ref={rootRef} className="space-y-3">
    {toolbarTarget ? controls && createPortal(controls, toolbarTarget) : controls}
    {children}
    {panel.can_edit && selected && modalHost && createPortal(<>
      {!modalTabsHost && workspaceButton}
      {workspaceOpen && <div className="absolute inset-0 z-[70] bg-dark-bg2 p-3"><PanelRowWorkspaceModal embedded showOverview={false} openAddTabOnMount panelKey={panelKey} rowId={selected.id} row={selected.row} rows={selected.rows} headers={selected.headers} canCustomize={canCustomize} contextLabel={contextLabel} onClose={() => setWorkspaceOpen(false)} /></div>}
    </>, modalHost)}
    {panel.can_edit && selected && modalTabsHost && createPortal(workspaceButton, modalTabsHost)}
  </div>;
}
