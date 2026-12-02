import { PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";
import { PanelTitle } from "../products/PanelTitle";
import { OrdersToolbar as ListingToolbar, OrdersPageTitle as ListingPageTitle, OrdersToolbarContext } from "../orders/OrdersToolbar";
import { useContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Columns3, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { parseClipboardTable } from "../designer/TaskSheetGrid";
import {
  ECOMMERCE_CHANGED_EVENT, ecommerceApi, errorMessage,
  type EcommerceColumn, type EcommerceDashboard, type EcommerceRow,
} from "../../lib/ecommerce";
import EcommerceConfirmDialog from "./EcommerceConfirmDialog";
import { ColumnPill, HEADER_TONE, PILL_LIFT } from "../ColumnPill";
import { ProductTableView } from "../table/ProductTableView";
import { ProductTableSortButton } from "../custom-pages/Filters";
import { compareTableCellValues } from "../../lib/tableSorting";
import { Modal } from "../panel/Modal";

const PAGE_SIZE = 100;

type DeleteTarget =
  | { kind: "rows"; rows: EcommerceRow[] }
  | { kind: "column"; column: EcommerceColumn };

/* A cell holds its own draft so typing never re-renders the whole grid; it
   saves on blur/Enter only when the value actually changed. */
function Cell({ value, readOnly, label, onCommit, onPasteBlock }: {
  value: string;
  readOnly: boolean;
  label: string;
  onCommit: (next: string) => void;
  onPasteBlock: (block: string[][]) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft !== value) onCommit(draft); };
  return (
    <input
      value={draft}
      readOnly={readOnly}
      aria-label={label}
      title={draft.length > 40 ? draft : undefined}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") { setDraft(value); event.currentTarget.blur(); }
      }}
      onPaste={event => {
        if (readOnly) return;
        const text = event.clipboardData.getData("text/plain");
        if (!text || (!text.includes("\t") && !text.includes("\n"))) return;
        event.preventDefault();
        onPasteBlock(parseClipboardTable(text.replace(/\r?\n$/, "")));
      }}
      className="h-9 w-full min-w-[140px] bg-transparent px-3 text-center text-xs text-dark-text outline-none transition-shadow read-only:cursor-default focus:relative focus:z-10 focus:bg-dark-bg2 focus:shadow-[inset_0_0_0_1.5px_rgb(99_102_241)]"
    />
  );
}

function HeaderCell({ column, canEdit, canDelete, onRename, onDelete, onPasteBlock }: {
  column: EcommerceColumn;
  canEdit: boolean;
  canDelete: boolean;
  onRename: (name: string) => void;
  onDelete: () => void;
  onPasteBlock: (block: string[][]) => void;
}) {
  const [draft, setDraft] = useState(column.name);
  useEffect(() => setDraft(column.name), [column.name]);
  const commit = () => {
    const next = draft.trim();
    if (!next) setDraft(column.name);
    else if (next !== column.name) onRename(next);
  };
  return (
    <div className="group/head flex h-11 min-w-[140px] items-center justify-center px-2">
      <div className={`relative flex h-7 min-w-[88px] max-w-[calc(100%-8px)] items-center justify-center overflow-hidden rounded-md border font-semibold uppercase tracking-wider ring-1 ring-inset transition-colors ${PILL_LIFT} ${HEADER_TONE.indigo}`}>
        <input
          value={draft}
          readOnly={!canEdit}
          aria-label={`Column ${column.name} name`}
          title={column.name}
          onChange={event => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={event => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") { setDraft(column.name); event.currentTarget.blur(); }
          }}
          onPaste={event => {
            if (!canEdit) return;
            const text = event.clipboardData.getData("text/plain");
            if (!text || (!text.includes("\t") && !text.includes("\n"))) return;
            event.preventDefault();
            onPasteBlock(parseClipboardTable(text.replace(/\r?\n$/, "")));
          }}
          style={{ width: `${Math.max(5, Math.min(22, draft.length + 1))}ch` }}
          className="box-content h-full min-w-0 bg-transparent px-3 text-center text-[11px] font-semibold uppercase tracking-wider text-inherit outline-none read-only:cursor-default"
        />
        {canDelete && (
          <button
            type="button"
            onClick={onDelete}
            title={`Delete column ${column.name}`}
            aria-label={`Delete column ${column.name}`}
            className="absolute right-0.5 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded text-current opacity-0 transition-all hover:bg-rose-500/15 hover:text-rose-600 focus-visible:opacity-100 group-hover/head:opacity-100 dark:hover:text-rose-300"
          >
            <Trash2 size={11} />
          </button>
        )}
      </div>
    </div>
  );
}

export default function EcommerceGrid({ dashboardKey, canEdit }: { dashboardKey: string; canEdit: boolean }) {
  const grouped = Boolean(useContext(OrdersToolbarContext));
  const [dash, setDash] = useState<EcommerceDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [toast, setToast] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: string; direction: "asc" | "desc" } | null>(null);
  const [editingColumnId, setEditingColumnId] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const toastTimer = useRef<number | undefined>(undefined);

  const notify = useCallback((tone: "ok" | "error", text: string) => {
    setToast({ tone, text });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), tone === "error" ? 6000 : 2600);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      setDash(await ecommerceApi.get(dashboardKey));
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [dashboardKey]);

  useEffect(() => {
    setDash(null); setSearch(""); setPage(0); setSelected(new Set()); setEditingTitle(false);
    void load();
  }, [load]);

  const columns = dash?.columns ?? [];
  const allRows = dash?.rows ?? [];
  const rowIndex = useMemo(() => new Map(allRows.map((row, index) => [row.id, index])), [allRows]);
  const filteredRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const filtered = needle ? allRows.filter(row => Object.values(row.values).some(value => value.toLowerCase().includes(needle))) : [...allRows];
    return sort ? filtered.sort((left, right) => compareTableCellValues(left.values[sort.key] || "", right.values[sort.key] || "") * (sort.direction === "asc" ? 1 : -1)) : filtered;
  }, [allRows, search, sort]);
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const visibleRows = filteredRows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every(row => selected.has(row.id));

  const run = async <T,>(work: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    try {
      const result = await work();
      if (success) notify("ok", success);
      return result;
    } catch (error) {
      notify("error", errorMessage(error));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const setCell = (row: EcommerceRow, column: EcommerceColumn, value: string) => {
    const key = String(column.id);
    const previous = row.values[key] ?? "";
    const apply = (next: string) => setDash(current => current && {
      ...current,
      rows: current.rows.map(item => {
        if (item.id !== row.id) return item;
        const values = { ...item.values };
        if (next) values[key] = next; else delete values[key];
        return { ...item, values };
      }),
    });
    apply(value);
    ecommerceApi.updateCells(dashboardKey, [{ row_id: row.id, col_id: column.id, value }])
      .catch(error => { apply(previous); notify("error", errorMessage(error)); });
  };

  const pasteAt = (startRow: number, startCol: number, block: string[][], headerRow = false) => {
    void run(async () => {
      const next = await ecommerceApi.paste(dashboardKey, { start_row: startRow, start_col: startCol, block, header_row: headerRow });
      setDash(next);
      const wide = Math.max(...block.map(line => line.length));
      return `${block.length - (headerRow ? 1 : 0)} rows × ${wide} columns pasted`;
    }).then(message => message && notify("ok", message));
  };

  const addRow = () => run(async () => {
    const { rows } = await ecommerceApi.addRows(dashboardKey, 1);
    setDash(current => current && { ...current, rows: [...current.rows, ...rows] });
    setSearch("");
    setPage(Math.floor(allRows.length / PAGE_SIZE));
  }, "Row added");

  const addColumn = () => run(async () => {
    const column = await ecommerceApi.addColumn(dashboardKey, `Column ${columns.length + 1}`);
    setDash(current => current && { ...current, columns: [...current.columns, column] });
  }, "Column added — click its name to rename it");

  const renameColumn = (column: EcommerceColumn, name: string) => run(async () => {
    const saved = await ecommerceApi.renameColumn(dashboardKey, column.id, name);
    setDash(current => current && { ...current, columns: current.columns.map(item => item.id === column.id ? saved : item) });
  });

  const saveTitle = () => {
    const label = titleDraft.trim();
    setEditingTitle(false);
    if (!dash || !label || label === dash.label) return;
    void run(async () => {
      await ecommerceApi.rename(dashboardKey, label);
      setDash(current => current && { ...current, label });
      window.dispatchEvent(new Event(ECOMMERCE_CHANGED_EVENT));
    }, "Title updated");
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    if (deleteTarget.kind === "rows") {
      const ids = deleteTarget.rows.map(row => row.id);
      await ecommerceApi.deleteRows(dashboardKey, ids);
      const gone = new Set(ids);
      setDash(current => current && { ...current, rows: current.rows.filter(row => !gone.has(row.id)) });
      setSelected(current => new Set([...current].filter(id => !gone.has(id))));
      notify("ok", `${ids.length} row${ids.length === 1 ? "" : "s"} moved to the Recycle Bin`);
    } else {
      const { column } = deleteTarget;
      await ecommerceApi.deleteColumn(dashboardKey, column.id);
      setDash(current => current && {
        ...current,
        columns: current.columns.filter(item => item.id !== column.id),
        rows: current.rows.map(row => {
          const values = { ...row.values };
          delete values[String(column.id)];
          return { ...row, values };
        }),
      });
      notify("ok", `Column “${column.name}” moved to the Recycle Bin`);
    }
  };

  const rowLabel = (row: EcommerceRow) => {
    const first = columns.find(column => row.values[String(column.id)]);
    const value = first ? row.values[String(first.id)] : "";
    return `Row ${(rowIndex.get(row.id) ?? 0) + 1}${value ? ` · ${value}` : ""}`;
  };

  if (loading && !dash) {
    return (
      <div className="space-y-3 p-6" aria-busy="true">
        <div className="h-7 w-56 animate-pulse rounded-md bg-dark-bg3" />
        <div className="h-9 w-full animate-pulse rounded-md bg-dark-bg3/70" />
        {Array.from({ length: 8 }, (_, i) => <div key={i} className="h-9 w-full animate-pulse rounded-md bg-dark-bg3/40" />)}
      </div>
    );
  }

  if (loadError || !dash) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-dark-text2">{loadError || "This dashboard could not be loaded."}</p>
        <button type="button" onClick={() => void load()} className="btn-secondary text-xs">Try again</button>
      </div>
    );
  }

  const columnTrack = columns.length <= 2 ? "minmax(200px, 280px)" : "minmax(160px, 240px)";
  const gridTemplate = `${canEdit ? "88px" : "56px"} repeat(${Math.max(columns.length, 1)}, ${columnTrack}) minmax(${canEdit ? "140px" : "0px"}, 1fr)`;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 sm:p-6">
      {/* Title — click to rename */}
      <ListingToolbar><div className="flex flex-wrap items-center justify-between gap-3">
        {editingTitle ? (
          <form onSubmit={event => { event.preventDefault(); saveTitle(); }} className="flex items-center gap-1.5">
            <input
              autoFocus
              value={titleDraft}
              maxLength={80}
              onChange={event => setTitleDraft(event.target.value)}
              onBlur={saveTitle}
              onKeyDown={event => { if (event.key === "Escape") setEditingTitle(false); }}
              aria-label="Dashboard title"
              className="input-field h-9 w-72 text-base font-semibold"
            />
            <button type="submit" aria-label="Save title" className="grid h-8 w-8 place-items-center rounded-md text-emerald-500 hover:bg-emerald-500/10"><Check size={15} /></button>
            <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => setEditingTitle(false)} aria-label="Cancel" className="grid h-8 w-8 place-items-center rounded-md text-dark-text3 hover:bg-dark-bg3"><X size={15} /></button>
          </form>
        ) : (
          <div className="group/title flex items-center gap-2 text-xl font-bold text-dark-text">
            <ListingPageTitle><PanelTitle className="text-xl font-bold">{dash.label}</PanelTitle></ListingPageTitle>
            {canEdit && (
              <button
                type="button"
                onClick={() => { setTitleDraft(dash.label); setEditingTitle(true); }}
                title="Rename dashboard"
                aria-label="Rename dashboard"
                className={`grid h-7 w-7 place-items-center rounded-md text-dark-text3 transition-opacity hover:bg-dark-bg3 hover:text-dark-text focus-visible:opacity-100 ${grouped ? "" : "opacity-0 group-hover/title:opacity-100"}`}
              >
                <Pencil size={13} />
              </button>
            )}
          </div>
        )}
        <span className="text-[11px] font-medium tabular-nums text-dark-text3">
          {allRows.length} rows × {columns.length} columns
        </span>
      </div></ListingToolbar>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input
            value={search}
            onChange={event => { setSearch(event.target.value); setPage(0); }}
            placeholder="Search rows…"
            aria-label="Search rows"
            className="input-field h-9 w-full pl-8 text-xs"
          />
        </label>
        <ListingToolbar>{canEdit && (
          <>
            <button type="button" disabled={busy} onClick={() => void addRow()} className="btn-secondary inline-flex h-9 items-center gap-1.5 text-xs disabled:opacity-50"><Plus size={13} /> Add row</button>
            {dashboardKey !== "size_chart" && <button type="button" disabled={busy} onClick={() => void addColumn()} className="btn-secondary inline-flex h-9 items-center gap-1.5 text-xs disabled:opacity-50"><Columns3 size={13} /> Add column</button>}
            {selected.size > 0 && (
              <button
                type="button"
                onClick={() => setDeleteTarget({ kind: "rows", rows: allRows.filter(row => selected.has(row.id)) })}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-500/20 dark:text-rose-300"
              >
                <Trash2 size={13} /> Delete {selected.size} selected
              </button>
            )}
          </>
        )}</ListingToolbar>
        {canEdit && <p className="ml-auto hidden text-[11px] text-dark-text3 lg:block">Paste from Google Sheets or Excel — the grid grows to fit.</p>}
      </div>

      {toast && (
        <div role={toast.tone === "error" ? "alert" : "status"} className={`rounded-md border px-3 py-2 text-xs ${toast.tone === "error" ? "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300" : "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}`}>
          {toast.text}
        </div>
      )}

      {/* Grid */}
      {dashboardKey === "size_chart" ? <div className="custom-scrollbar min-h-0 flex-1 overflow-auto rounded-lg border border-dark-border bg-dark-bg2">
        <ProductTableView id={`ecommerce-${dashboardKey}`} label={dash.label} lockedColumns={["__row"]} onAddColumn={canEdit && !busy ? () => { void addColumn(); } : undefined} onConfigureColumn={canEdit ? label => { const column = columns.find(column => column.name === label); if (column) setEditingColumnId(column.id); } : undefined}>
          <table className="w-full text-xs" aria-label={dash.label}>
            <thead><tr>
              <th data-col="__row"><label className="inline-flex items-center gap-2">{canEdit && <input type="checkbox" aria-label="Select all rows on this page" checked={allVisibleSelected} onChange={() => setSelected(current => { const next = new Set(current); visibleRows.forEach(row => allVisibleSelected ? next.delete(row.id) : next.add(row.id)); return next; })} />}Row</label></th>
              {columns.map((column, colIndex) => <th key={column.id} data-col={String(column.id)}>
                <ProductTableSortButton direction={sort?.key === String(column.id) ? sort.direction : undefined} onSort={() => { setSort(previous => ({ key: String(column.id), direction: previous?.key === String(column.id) && previous.direction === "asc" ? "desc" : "asc" })); setPage(0); }}>{column.name}</ProductTableSortButton>
              </th>)}
              {canEdit && <th data-col="__actions"><span className={PRODUCT_TABLE_HEADER_PILL}>Actions</span></th>}
            </tr></thead>
            <tbody>{visibleRows.map(row => { const index = rowIndex.get(row.id) ?? 0; return <tr key={row.id} className={selected.has(row.id) ? "bg-indigo-500/10" : ""}>
              <td><label className="inline-flex items-center gap-2">{canEdit && <input type="checkbox" checked={selected.has(row.id)} aria-label={`Select row ${index + 1}`} onChange={() => setSelected(current => { const next = new Set(current); if (!next.delete(row.id)) next.add(row.id); return next; })} />}{index + 1}</label></td>
              {columns.map((column, colIndex) => <td key={column.id}><Cell value={row.values[String(column.id)] ?? ""} readOnly={!canEdit} label={`Row ${index + 1}, ${column.name}`} onCommit={value => setCell(row, column, value)} onPasteBlock={block => pasteAt(index, colIndex, block)} /></td>)}
              {canEdit && <td><button type="button" aria-label={`Delete row ${index + 1}`} onClick={() => setDeleteTarget({ kind: "rows", rows: [row] })} className="rounded p-1.5 text-dark-text3 hover:text-rose-500"><Trash2 size={13} /></button></td>}
            </tr>; })}{!visibleRows.length && <tr><td colSpan={columns.length + (canEdit ? 2 : 1)} className="py-12 text-center text-dark-text3">No matching rows.</td></tr>}</tbody>
          </table>
        </ProductTableView>
      </div> : (
      <div className="custom-scrollbar min-h-0 flex-1 overflow-auto rounded-lg border border-dark-border bg-dark-bg2">
        <div className="min-w-max" role="table" aria-label={dash.label}>
          <div role="row" className="sticky top-0 z-20 grid border-b border-dark-border bg-dark-bg3" style={{ gridTemplateColumns: gridTemplate }}>
            <div role="columnheader" className="sticky left-0 z-10 flex h-11 items-center gap-2 border-r border-dark-border bg-dark-bg3 px-3">
              {canEdit && (
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={() => setSelected(current => {
                    const next = new Set(current);
                    visibleRows.forEach(row => allVisibleSelected ? next.delete(row.id) : next.add(row.id));
                    return next;
                  })}
                  aria-label="Select all rows on this page"
                  className="h-3.5 w-3.5 cursor-pointer accent-indigo-600"
                />
              )}
              <ColumnPill label="Row" tone="indigo" />
            </div>
            {columns.map((column, colIndex) => (
              <div role="columnheader" key={column.id} className="border-r border-dark-border/70">
                <HeaderCell
                  column={column}
                  canEdit={canEdit}
                  canDelete={canEdit && columns.length > 1}
                  onRename={name => void renameColumn(column, name)}
                  onDelete={() => setDeleteTarget({ kind: "column", column })}
                  onPasteBlock={block => pasteAt(0, colIndex, block, true)}
                />
              </div>
            ))}
            {canEdit && (
              <button type="button" disabled={busy} onClick={() => void addColumn()} title="Add column" aria-label="Add column" className="grid h-11 place-items-center transition-opacity hover:opacity-80 disabled:opacity-50">
                <ColumnPill label="Add" tone="emerald" icon={<Plus size={11} />} />
              </button>
            )}
          </div>

          {visibleRows.map(row => {
            const index = rowIndex.get(row.id) ?? 0;
            const isSelected = selected.has(row.id);
            return (
              <div role="row" key={row.id} className={`group/row grid border-b border-dark-border/60 transition-colors ${isSelected ? "bg-indigo-500/5" : "hover:bg-dark-bg3/40"}`} style={{ gridTemplateColumns: gridTemplate }}>
                <div role="rowheader" className={`sticky left-0 z-10 flex h-9 items-center justify-center border-r border-dark-border/70 px-3 text-center text-[11px] font-semibold tabular-nums text-dark-text3 ${isSelected ? "bg-indigo-50 dark:bg-dark-bg3" : "bg-dark-bg2"}`}>
                  {canEdit && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => setSelected(current => {
                        const next = new Set(current);
                        if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
                        return next;
                      })}
                      aria-label={`Select row ${index + 1}`}
                      className="absolute left-3 h-3.5 w-3.5 cursor-pointer accent-indigo-600"
                    />
                  )}
                  <span>{index + 1}</span>
                </div>
                {columns.map((column, colIndex) => (
                  <div role="cell" key={column.id} className="border-r border-dark-border/40">
                    <Cell
                      value={row.values[String(column.id)] ?? ""}
                      readOnly={!canEdit}
                      label={`Row ${index + 1}, ${column.name}`}
                      onCommit={value => setCell(row, column, value)}
                      onPasteBlock={block => pasteAt(index, colIndex, block)}
                    />
                  </div>
                ))}
                {canEdit && (
                  <div role="cell" className="grid place-items-center">
                    <button
                      type="button"
                      onClick={() => setDeleteTarget({ kind: "rows", rows: [row] })}
                      title={`Delete row ${index + 1}`}
                      aria-label={`Delete row ${index + 1}`}
                      className="grid h-7 w-7 place-items-center rounded-md text-dark-text3 opacity-40 transition-all hover:bg-rose-500/10 hover:text-rose-500 hover:opacity-100 focus-visible:opacity-100 group-hover/row:opacity-100"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}

          {visibleRows.length === 0 && (
            <div className="px-4 py-12 text-center text-xs text-dark-text3">
              {search ? "No rows match your search." : canEdit ? "No rows yet — add a row, or paste a block from Google Sheets or Excel into the header." : "No rows yet."}
            </div>
          )}
        </div>
      </div>

      )}
      {pageCount > 1 && (
        <div className="flex items-center justify-end gap-2 text-[11px] text-dark-text3">
          <span className="tabular-nums">
            {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, filteredRows.length)} of {filteredRows.length}
          </span>
          <button type="button" disabled={safePage === 0} onClick={() => setPage(safePage - 1)} aria-label="Previous page" className="tdo-pager-btn"><ChevronLeft size={14} /></button>
          <button type="button" disabled={safePage >= pageCount - 1} onClick={() => setPage(safePage + 1)} aria-label="Next page" className="tdo-pager-btn"><ChevronRight size={14} /></button>
        </div>
      )}

      {dashboardKey === "size_chart" && canEdit && editingColumnId !== null && columns.some(column => column.id === editingColumnId) && <Modal title="Manage column" width={400} onClose={() => setEditingColumnId(null)}><div className="p-4">{columns.filter(column => column.id === editingColumnId).map(column => <HeaderCell key={column.id} column={column} canEdit canDelete={columns.length > 1} onRename={name => { void renameColumn(column, name); setEditingColumnId(null); }} onDelete={() => { setDeleteTarget({ kind: "column", column }); setEditingColumnId(null); }} onPasteBlock={block => pasteAt(0, columns.indexOf(column), block, true)} />)}</div></Modal>}
      {deleteTarget && (
        <EcommerceConfirmDialog
          title={deleteTarget.kind === "column"
            ? <>Do you really want to delete the column <strong className="font-bold">{deleteTarget.column.name}</strong>?</>
            : deleteTarget.rows.length === 1
              ? <>Do you really want to delete <strong className="font-bold">{rowLabel(deleteTarget.rows[0])}</strong>?</>
              : <>Do you really want to delete these <strong className="font-bold">{deleteTarget.rows.length} rows</strong>?</>}
          detail={deleteTarget.kind === "column"
            ? "All values in this column will be removed. You can restore it from Settings › Recycle Bin."
            : "The row values will be removed. You can restore them from Settings › Recycle Bin."}
          items={deleteTarget.kind === "rows" && deleteTarget.rows.length > 1 ? deleteTarget.rows.map(rowLabel) : undefined}
          onConfirm={confirmDelete}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
