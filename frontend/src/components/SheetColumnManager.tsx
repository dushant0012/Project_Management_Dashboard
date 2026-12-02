import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";

export interface ManagedSheetColumn {
  name: string;
  col_index: number;
  letter?: string;
}

interface SheetColumnApi {
  getColumns?: () => Promise<{
    columns: ManagedSheetColumn[];
    headers?: string[];
    spreadsheet_id: string;
    sheet_name: string;
  }>;
  get: () => Promise<{
    columns?: ManagedSheetColumn[];
    headers?: string[];
    spreadsheet_id: string;
    sheet_name: string;
  }>;
  addColumn: (data: { name: string }) => Promise<any>;
  deleteColumn: (colIndex: number) => Promise<any>;
}

interface Props {
  sheetApi: SheetColumnApi;
  canEdit: boolean;
  label?: string;
  showLabel?: boolean;
  showDelete?: boolean;
  onChanged?: () => void;
}

function columnLetter(index: number) {
  if (index < 0) return "";
  let n = index;
  let result = "";
  while (n >= 0) {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

export default function SheetColumnManager({
  sheetApi,
  canEdit,
  label = "Status",
  showLabel = true,
  showDelete = true,
  onChanged,
}: Props) {
  const [columns, setColumns] = useState<ManagedSheetColumn[]>([]);
  const [newColumnName, setNewColumnName] = useState("");
  const [deleteColumnIndex, setDeleteColumnIndex] = useState("");
  const [showAddModal, setShowAddModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const loadColumns = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = sheetApi.getColumns ? await sheetApi.getColumns() : await sheetApi.get();
      const nextColumns = (data.columns || []).map((col) => ({
        ...col,
        letter: col.letter || columnLetter(col.col_index),
      }));
      setColumns(nextColumns);
      setDeleteColumnIndex((current) => {
        if (current && nextColumns.some((col) => String(col.col_index) === current)) return current;
        return nextColumns.length ? String(nextColumns[nextColumns.length - 1].col_index) : "";
      });
    } catch (err: any) {
      setError(err?.message || "Failed to load sheet columns");
    } finally {
      setLoading(false);
    }
  }, [sheetApi]);

  useEffect(() => {
    loadColumns();
  }, [loadColumns]);

  const selectedDeleteColumn = useMemo(
    () => columns.find((col) => String(col.col_index) === deleteColumnIndex) || null,
    [columns, deleteColumnIndex]
  );

  const closeAddModal = () => {
    if (saving) return;
    setShowAddModal(false);
    setNewColumnName("");
    setError("");
  };

  const closeDeleteModal = () => {
    if (saving) return;
    setShowDeleteModal(false);
    setError("");
  };

  const handleAddColumn = async () => {
    const name = newColumnName.trim();
    if (!name || !canEdit || saving) return;
    setSaving(true);
    setError("");
    try {
      await sheetApi.addColumn({ name });
      setNewColumnName("");
      setShowAddModal(false);
      await loadColumns();
      onChanged?.();
    } catch (err: any) {
      setError(err?.message || "Failed to add column");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteColumn = async () => {
    if (!selectedDeleteColumn || !canEdit || saving) return;
    setSaving(true);
    setError("");
    try {
      await sheetApi.deleteColumn(selectedDeleteColumn.col_index);
      setShowDeleteModal(false);
      await loadColumns();
      onChanged?.();
    } catch (err: any) {
      setError(err?.message || "Failed to delete column");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex items-center gap-2">
        {showLabel && (
          <span className="text-[11px] font-bold uppercase tracking-wider text-dark-text3">
            {label}
          </span>
        )}
        {showDelete && (
          <button
            type="button"
            onClick={() => setShowDeleteModal(true)}
            disabled={!canEdit || loading || saving || !columns.length}
            className="p-0.5 text-dark-text3 transition hover:text-red-300 disabled:opacity-40"
            title="Delete source sheet column"
          >
            <Trash2 size={11} />
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          disabled={!canEdit || loading || saving}
          className={`${showLabel || showDelete ? "ml-2" : ""} inline-flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-500/50 bg-indigo-500/10 text-indigo-300 transition hover:bg-indigo-500/20 disabled:opacity-40`}
          title="Add column header"
        >
          <Plus size={14} />
        </button>
      </div>

      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-dark-bg/85 p-4 backdrop-blur-sm">
          <div className="card relative w-full max-w-sm border-dark-border shadow-2xl">
            <button
              type="button"
              onClick={closeAddModal}
              className="absolute right-3 top-3 text-dark-text3 transition hover:text-dark-text"
            >
              <X size={16} />
            </button>

            <h3 className="mb-1 flex items-center gap-2 text-sm font-bold text-dark-text">
              <Plus size={16} className="text-indigo-400" />
              Add Column Header
            </h3>
            <p className="mb-4 text-xs text-dark-text3">
              Enter the name of the new column to append to the right side of the sheet.
            </p>

            <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-dark-text3">
              Column Title
            </label>
            <input
              value={newColumnName}
              onChange={(event) => setNewColumnName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") handleAddColumn();
                if (event.key === "Escape") closeAddModal();
              }}
              autoFocus
              disabled={saving}
              placeholder="Enter column name..."
              className="input-field mb-3 w-full text-xs"
            />

            {error && <p className="mb-3 text-[10px] text-red-300">{error}</p>}

            <div className="mt-4 flex justify-end gap-2 border-t border-dark-border pt-4">
              <button type="button" onClick={closeAddModal} disabled={saving} className="btn-secondary text-xs">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAddColumn}
                disabled={saving || !newColumnName.trim()}
                className="btn-primary text-xs disabled:opacity-50"
              >
                {saving ? "Adding..." : "Add Column"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDeleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-dark-bg/85 p-4 backdrop-blur-sm">
          <div className="card relative w-full max-w-sm border-dark-border shadow-2xl">
            <button
              type="button"
              onClick={closeDeleteModal}
              className="absolute right-3 top-3 text-dark-text3 transition hover:text-dark-text"
            >
              <X size={16} />
            </button>

            <h3 className="mb-1 flex items-center gap-2 text-sm font-bold text-red-300">
              <Trash2 size={16} />
              Delete Column
            </h3>
            <p className="mb-4 text-xs text-dark-text3">
              Select the source sheet column to permanently remove.
            </p>

            <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-dark-text3">
              Column
            </label>
            <select
              value={deleteColumnIndex}
              onChange={(event) => setDeleteColumnIndex(event.target.value)}
              disabled={saving || !columns.length}
              className="mb-3 h-9 w-full rounded-lg border border-dark-border bg-dark-bg3 px-3 text-xs text-dark-text outline-none focus:border-indigo-500/50"
            >
              {columns.map((col) => (
                <option key={col.col_index} value={col.col_index}>
                  {col.letter || columnLetter(col.col_index)} - {col.name || "Blank header"}
                </option>
              ))}
            </select>

            {error && <p className="mb-3 text-[10px] text-red-300">{error}</p>}

            <div className="mt-4 flex justify-end gap-2 border-t border-dark-border pt-4">
              <button type="button" onClick={closeDeleteModal} disabled={saving} className="btn-secondary text-xs">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteColumn}
                disabled={saving || !selectedDeleteColumn}
                className="rounded-lg bg-red-500 px-4 py-2 text-xs font-bold text-white transition hover:bg-red-600 disabled:opacity-50"
              >
                {saving ? "Deleting..." : "Delete Column"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
