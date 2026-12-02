import ColorableTable from "../../table/ColorableTable";
import BodySkeleton from "../../loading/BodySkeleton";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ExternalLink,
  FileSpreadsheet,
  RefreshCw,
  Search,
  Table2,
} from "lucide-react";
import { useGetSEOSheetDataQuery } from "../../../store/seoApi";
import { api } from "../../../lib/api";
import { AddColumnHeader, DeletableColumnHeader } from "../../InlineSheetColumnControls";

type SheetColumn = {
  name: string;
  col_index: number;
  letter?: string;
};

type SheetTab = {
  name: string;
  headers: string[];
  columns?: SheetColumn[];
  rows: Record<string, string>[];
  row_count: number;
  error?: string;
};

type SheetPayload = {
  spreadsheet_id: string;
  sheet_url: string;
  tabs: SheetTab[];
  tab_names: string[];
  errors: Record<string, string>;
  _meta?: {
    generated_at?: string;
    cached?: boolean;
    max_rows_per_tab?: number;
  };
};

const SEO_SHEET_KEYS: Record<string, string> = {
  TDO: "seo_tdo",
  pages: "seo_pages",
  "Kos product issue": "seo_kos_product_issue",
  Wholesaletdo: "seo_wholesaletdo",
};

interface Props {
  auth: {
    canEdit: (section: string) => boolean;
  };
}

function cellDisplay(value: unknown) {
  const text = value == null ? "" : String(value);
  return text || "-";
}

function isUrl(value: unknown) {
  const text = String(value || "");
  return text.startsWith("http://") || text.startsWith("https://");
}

function shortUrl(value: string) {
  try {
    const url = new URL(value);
    return `${url.hostname}${url.pathname}`.slice(0, 56);
  } catch {
    return value.slice(0, 56);
  }
}

export default function SEOSheetDataTab({ auth }: Props) {
  const [activeTab, setActiveTab] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [refreshKey, setRefreshKey] = useState(Date.now());
  const [retriedCredentialError, setRetriedCredentialError] = useState(false);
  const [deletingColumnIndex, setDeletingColumnIndex] = useState<number | null>(null);
  const [columnError, setColumnError] = useState("");
  const [savingCell, setSavingCell] = useState<string | null>(null);

  const { data, isFetching, isError, error } = useGetSEOSheetDataQuery(
    { tab: activeTab, force: refreshKey > 0, refreshKey },
  );

  const payload = data as SheetPayload | undefined;
  const tabs = payload?.tabs ?? [];
  const current = activeTab
    ? tabs.find((tab) => tab.name === activeTab) ?? tabs[0]
    : tabs[0];
  const tabNames = payload?.tab_names ?? tabs.map((t) => t.name);

  const filteredRows = useMemo(() => {
    const rows = current?.rows ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      Object.values(row).some((value) => String(value || "").toLowerCase().includes(q)),
    );
  }, [current, query]);

  const totalRows = useMemo(
    () => tabs.reduce((sum, tab) => sum + (tab.row_count || 0), 0),
    [tabs],
  );

  useEffect(() => {
    if (
      current?.error?.includes("No Google credentials found") &&
      !retriedCredentialError
    ) {
      setRetriedCredentialError(true);
      setRefreshKey(Date.now());
    }
  }, [current?.error, retriedCredentialError]);

  const handleRefresh = () => {
    setRefreshKey(Date.now());
  };

  const currentSheetKey = current?.name ? SEO_SHEET_KEYS[current.name] : "";
  const canEditSheet = Boolean(currentSheetKey && auth.canEdit("seo"));
  const currentSheetApi = currentSheetKey ? api.templateSheet.forSheet(currentSheetKey) : null;
  const currentColumns = useMemo<SheetColumn[]>(() => {
    if (!current) return [];
    if (current.columns?.length) return current.columns;
    return current.headers.map((header, idx) => ({
      name: header,
      col_index: idx,
    }));
  }, [current]);

  useEffect(() => {
    setColumnError("");
    setDeletingColumnIndex(null);
    setSavingCell(null);
  }, [current?.name]);

  const addColumn = async (name: string) => {
    if (!currentSheetApi) return;
    setColumnError("");
    await currentSheetApi.addColumn({ name });
    handleRefresh();
  };

  const deleteColumn = async (column: SheetColumn) => {
    if (!currentSheetApi || !canEditSheet || deletingColumnIndex !== null) return;

    const label = column.name || column.letter || `Column ${column.col_index + 1}`;
    const confirmed = window.confirm(`Delete column "${label}" from ${current?.name || "this sheet"}?`);
    if (!confirmed) return;

    setDeletingColumnIndex(column.col_index);
    setColumnError("");
    try {
      await currentSheetApi.deleteColumn(column.col_index);
      handleRefresh();
    } catch (err: any) {
      setColumnError(err?.message || "Failed to delete column.");
    } finally {
      setDeletingColumnIndex(null);
    }
  };

  const saveCell = async (sheetRow: number, colIndex: number, value: string) => {
    const key = `${sheetRow}:${colIndex}`;
    if (!currentSheetApi || savingCell === key) return;

    setSavingCell(key);
    setColumnError("");
    try {
      await currentSheetApi.updateCell({ sheet_row: sheetRow, col_index: colIndex, value });
      handleRefresh();
    } catch (err: any) {
      setColumnError(err?.message || "Failed to save cell.");
    } finally {
      setSavingCell(null);
    }
  };

  if (isError) {
    const detail = (error as any)?.data?.detail || "Unable to load SEO sheet data.";
    return (
      <PageLoadingBoundary skeletonKey="seo" name="SEO Sheet Data" loading={isFetching && !current} error={isError && !current} scope="local" contentOnly tab="sheet_data">
<div className="card border-red-500/20 bg-red-500/[0.04]">
        <div className="flex items-center gap-2 text-red-300 text-sm font-semibold mb-1">
          <AlertCircle size={15} />
          Sheet data unavailable
        </div>
        <p className="text-xs text-dark-text3">{detail}</p>
      </div>
</PageLoadingBoundary>
    );
  }

  return (
    <PageLoadingBoundary skeletonKey="seo" name="SEO Sheet Data" loading={isFetching && !current} error={isError && !current} scope="local" contentOnly tab="sheet_data">
<div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <div className="card">
          <div className="flex items-center gap-2 text-dark-text3 text-[11px] mb-1">
            <FileSpreadsheet size={13} className="text-emerald-400" />
            Source Tabs
          </div>
          <div className="text-xl font-black text-dark-text tabular-nums">{tabNames.length}</div>
        </div>
        <div className="card">
          <div className="flex items-center gap-2 text-dark-text3 text-[11px] mb-1">
            <Table2 size={13} className="text-indigo-400" />
            Rows Loaded
          </div>
          <div className="text-xl font-black text-dark-text tabular-nums">
            {(activeTab ? current?.row_count ?? 0 : totalRows).toLocaleString()}
          </div>
        </div>
        <div className="card">
          <div className="text-dark-text3 text-[11px] mb-1">Last Sync</div>
          <div className="text-xs font-semibold text-dark-text2 truncate">
            {payload?._meta?.generated_at
              ? new Date(payload._meta.generated_at).toLocaleString()
              : isFetching ? "Loading..." : "-"}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div className="flex flex-wrap gap-1.5">
            {tabNames.map((name) => (
              <button
                key={name}
                onClick={() => setActiveTab(name)}
                className={`text-[10px] font-semibold px-2.5 py-1 rounded-md border transition-colors ${
                  (activeTab ?? current?.name) === name
                    ? "bg-dark-accent text-white border-dark-accent"
                    : "bg-dark-bg3 text-dark-text3 border-dark-border hover:text-dark-text2"
                }`}
                title={name}
              >
                {name}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {payload?.sheet_url && (
              <a
                href={payload.sheet_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-dark-border text-[10px] font-semibold text-dark-text3 hover:text-dark-text2 hover:border-dark-border2"
              >
                <ExternalLink size={11} />
                Open Sheet
              </a>
            )}
            <button
              onClick={handleRefresh}
              disabled={isFetching}
              className="btn-primary disabled:opacity-50"
              title="Refresh from Google Sheets"
             aria-busy={isFetching}>
              <RefreshCw size={11} />
              {isFetching ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>

        <div className="relative mb-3 max-w-sm">
          <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sheet rows"
            className="w-full bg-dark-bg3 border border-dark-border rounded-lg pl-8 pr-3 py-2 text-xs text-dark-text outline-none focus:border-indigo-500/50"
          />
        </div>
        {columnError && (
          <div className="mb-3 rounded-lg border border-red-500/20 bg-red-500/[0.04] px-3 py-2 text-xs text-red-300">
            {columnError}
          </div>
        )}

        {<PageLoadingBoundary compact loading={!!(isFetching && !current)} skeleton={<BodySkeleton name="SEO sheet" kind="table" labels={["Row", ...(currentColumns.length ? currentColumns.map(column => column.name || "") : Array.from({ length: 6 }, () => ""))]} rows={5} />}>{isFetching && !current ? null : current?.error ? (
          <div className="rounded-lg border border-red-500/20 bg-red-500/[0.04] p-3 text-xs text-red-300">
            {current.error}
          </div>
        ) : !current || current.row_count === 0 ? (
          <div className="rounded-lg border border-dark-border bg-dark-bg3/30 p-4 text-xs text-dark-text3">
            No sheet rows found.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[560px] overflow-y-auto rounded-lg border border-dark-border/60">
            <ColorableTable id="SEOSheetDataTab-1"><table className="w-full min-w-[980px] text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-dark-bg2">
                <tr className="border-b-2 border-dark-border">
                  <th className="w-16 px-2 py-2.5 text-left text-[10px] uppercase tracking-wide text-dark-text3">
                    Row
                  </th>
                  {currentColumns.map((column, headerIndex) => {
                    const header = column.name || current.headers[headerIndex] || `Column ${headerIndex + 1}`;
                    const isDeleting = deletingColumnIndex === column.col_index;
                    return (
                      <DeletableColumnHeader
                        key={`${column.col_index}-${header}`}
                        column={column}
                        label={header}
                        canDelete={canEditSheet}
                        isDeleting={isDeleting}
                        deleteDisabled={deletingColumnIndex !== null}
                        onDelete={deleteColumn}
                        className="group px-3 py-2 text-left text-[10px] uppercase tracking-wide text-dark-text3 min-w-32"
                      />
                    );
                  })}
                  <AddColumnHeader
                    canEdit={canEditSheet}
                    onAdd={addColumn}
                    onError={setColumnError}
                    onStart={() => setColumnError("")}
                    thClassName="px-3 py-2 text-right text-[10px] uppercase tracking-wide text-dark-text3"
                  />
                </tr>
              </thead>
              <tbody>
                {filteredRows.slice(0, 300).map((row, idx) => (
                  <tr
                    key={`${row._sheet_row || idx}-${idx}`}
                    className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10"
                  >
                    <td className="px-2 py-2 text-[10px] text-dark-text3 tabular-nums">
                      {row._sheet_row || idx + 2}
                    </td>
                    {currentColumns.map((column, headerIndex) => {
                      const header = column.name || current.headers[headerIndex] || `Column ${headerIndex + 1}`;
                      const value = row[header];
                      const sheetRow = Number(row._sheet_row || row.sheet_row || idx + 2);
                      const colIndex = Number(column.col_index);
                      const editKey = `${sheetRow}:${colIndex}`;
                      const isSaving = savingCell === editKey;
                      return (
                        <td key={`${column.col_index}-${header}`} className="px-2 py-2 text-dark-text2 align-top max-w-72">
                          <div className="relative">
                            <input
                              key={`${editKey}:${String(value || "")}`}
                              defaultValue={String(value || "")}
                              disabled={!canEditSheet || !Number.isFinite(sheetRow) || !Number.isFinite(colIndex) || isSaving}
                              onBlur={(event) => {
                                const next = event.currentTarget.value;
                                if (next !== String(value || "")) saveCell(sheetRow, colIndex, next);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  event.currentTarget.blur();
                                }
                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  event.currentTarget.value = String(value || "");
                                  event.currentTarget.blur();
                                }
                              }}
                              className="min-h-8 w-44 rounded-md border border-transparent bg-transparent px-2 py-1 text-[11px] text-dark-text2 outline-none transition-colors placeholder:text-dark-text3/50 hover:border-dark-border/70 hover:bg-dark-bg3 focus:border-indigo-400 focus:bg-dark-bg3 disabled:cursor-default disabled:opacity-100"
                              placeholder="-"
                              title={isUrl(value) ? shortUrl(String(value)) : String(value || "")}
                            />
                            {isSaving && <RefreshCw size={11} className="absolute right-2 top-2 text-dark-accent" />}
                          </div>
                        </td>
                      );
                    })}
                    <td className="px-2 py-2" />
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>
        )}</PageLoadingBoundary>}

        {filteredRows.length > 300 && (
          <div className="text-[10px] text-dark-text3 mt-2">
            Showing first 300 matching rows. Narrow the search to inspect more specific results.
          </div>
        )}
      </div>
    </div>
</PageLoadingBoundary>
  );
}
