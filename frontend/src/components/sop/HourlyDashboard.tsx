import "./sopTableDensity.css";
import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { FilterDropdown, TemplateDateControls } from "../custom-pages/Filters";
import { useTeamSearch, teamMatchesSearch } from "../teamAutomationFilters";
import { OrdersToolbar as TeamToolbar } from "../orders/OrdersToolbar";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ClipboardList,
  LockKeyhole,
  Plus,
  RefreshCcw,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { api } from '../../lib/api';
import type { TdoHourlyRow, TdoHourlySheetResponse } from '../../lib/api';

const EMPLOYEE_WIDTH = 190;
const SLOT_WIDTH = 220;
const DELETE_WIDTH = 56;
const CELL_BORDER = 'border-r border-dark-border/60';

function kolkataDateKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value || '';
  const month = parts.find((part) => part.type === 'month')?.value || '';
  const day = parts.find((part) => part.type === 'day')?.value || '';
  return [year, month, day].join('-');
}

function addDays(dateKey: string, amount: number): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + amount);
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function formatDate(dateKey: string): string {
  const date = new Date(dateKey + 'T00:00:00');
  if (Number.isNaN(date.getTime())) return dateKey;
  return date.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

interface HourlyCellProps {
  value: string;
  canEdit: boolean;
  saving: boolean;
  label: string;
  onSave: (value: string) => Promise<void>;
}

function HourlyCell({ value, canEdit, saving, label, onSave }: HourlyCellProps) {
  const [draft, setDraft] = useState(value);
  const cancelledRef = useRef(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  if (!canEdit) {
    return (
      <div title={value} className="truncate text-center text-xs text-dark-text2">
        {value || <span className="text-dark-text3/45">—</span>}
      </div>
    );
  }

  const handleBlur = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      setDraft(value);
      return;
    }

    const nextValue = draft.trim();
    setDraft(nextValue);
    if (nextValue !== value) void onSave(nextValue);
  };

  return (
    <div className="relative">
      <textarea
        value={draft}
        maxLength={5000}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={handleBlur}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            cancelledRef.current = true;
            setDraft(value);
            event.currentTarget.blur();
          } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        disabled={saving}
        rows={1}
        aria-label={label}
        placeholder="Describe work completed…"
        title={value || "Saves automatically when you leave the cell"}
        className="block h-7 w-full text-center resize-none overflow-hidden whitespace-nowrap rounded-lg border border-transparent bg-transparent px-2 py-1 text-xs leading-4 focus:h-[76px] focus:overflow-auto focus:whitespace-pre-wrap text-dark-text outline-none transition-colors placeholder:text-dark-text3/35 hover:border-dark-border2 hover:bg-dark-bg3/40 focus:border-indigo-500/60 focus:bg-dark-bg3 focus:shadow-[0_0_0_3px_rgba(99,102,241,0.12)] disabled:cursor-wait disabled:opacity-55"
      />
      {saving && (
        <RefreshCcw
          size={11}
          className="absolute right-2 top-2 text-indigo-400"
          aria-label="Saving"
        />
      )}
    </div>
  );
}

export function HourlyDashboard({ isAdmin = false, canEditAll = false }: { isAdmin?: boolean; canEditAll?: boolean }) {
  const { search: teamSearch, grouped } = useTeamSearch();
  const initialDate = useMemo(() => kolkataDateKey(), []);
  const [selectedDate, setSelectedDate] = useState(initialDate);
  const [today, setToday] = useState(initialDate);
  const [sheet, setSheet] = useState<TdoHourlySheetResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [savingCells, setSavingCells] = useState<Set<string>>(new Set());
  const [selectedEmployee, setSelectedEmployee] = useState('');
  const requestVersionRef = useRef(0);

  const fetchData = useCallback(async (refresh = false) => {
    const requestDate = selectedDate;
    const requestVersion = ++requestVersionRef.current;
    setLoading(true);
    setError(null);
    if (refresh) setSaveError(null);

    try {
      const response = await api.getTdoHourlySheet({
        date: requestDate,
        refresh: refresh || undefined,
      });
      if (requestVersion !== requestVersionRef.current) return;

      setSheet(response);
      setToday(response.today);
      setLastUpdated(new Date());

      if (requestDate > response.today) {
        setSelectedDate(response.today);
      }
    } catch (err) {
      if (requestVersion !== requestVersionRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load the hourly work log');
    } finally {
      if (requestVersion === requestVersionRef.current) setLoading(false);
    }
  }, [selectedDate]);

  useEffect(() => {
    setSaveError(null);
    void fetchData();
  }, [fetchData]);

  const activeSheet = sheet?.date === selectedDate ? sheet : null;
  const headers = activeSheet?.headers.slice(0, 12) ?? [];
  const rows = activeSheet?.rows ?? [];
  const slotHeaders = headers.slice(1);
  const canManageRows = isAdmin;
  const tableWidth = EMPLOYEE_WIDTH + slotHeaders.length * SLOT_WIDTH + (canManageRows ? DELETE_WIDTH : 0);

  const employeeOptions = useMemo(() => {
    const uniqueRows = new Map<number | null, TdoHourlyRow>();
    rows.forEach((row) => {
      const employee = (row.values[0] || '').trim();
      if (employee && !uniqueRows.has(row.employee_id)) {
        uniqueRows.set(row.employee_id, row);
      }
    });

    const nameCounts = new Map<string, number>();
    uniqueRows.forEach((row) => {
      const key = (row.values[0] || '').trim().toLocaleLowerCase();
      nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
    });

    return Array.from(uniqueRows.values())
      .map((row) => {
        const employee = (row.values[0] || '').trim();
        const hasDuplicateName = (nameCounts.get(employee.toLocaleLowerCase()) || 0) > 1;
        return {
          value: String(row.employee_id),
          label: hasDuplicateName ? `${employee} (#${row.employee_id})` : employee,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [rows]);

  useEffect(() => {
    if (
      selectedEmployee
      && !employeeOptions.some((option) => option.value === selectedEmployee)
    ) {
      setSelectedEmployee('');
    }
  }, [employeeOptions, selectedEmployee]);

  const filteredRows = useMemo(
    () => rows.filter(row => (!selectedEmployee || String(row.employee_id) === selectedEmployee) && teamMatchesSearch(teamSearch, ...row.values)),
    [rows, selectedEmployee, teamSearch],
  );

  const filledSlots = useMemo(
    () => filteredRows.reduce(
      (count, row) => count + slotHeaders.reduce(
        (rowCount, _header, slotIndex) => rowCount + ((row.values[slotIndex + 1] || '').trim() ? 1 : 0),
        0,
      ),
      0,
    ),
    [filteredRows, slotHeaders],
  );

  const saveCell = async (
    row: TdoHourlyRow,
    colIndex: number,
    newValue: string,
  ) => {
    const workDate = activeSheet?.date;
    if (!workDate || !row.can_edit || colIndex < 1) return;

    const currentRow = activeSheet.rows.find((candidate) => candidate.sheet_row === row.sheet_row);
    const oldValue = currentRow?.values[colIndex] || '';
    if (newValue === oldValue) return;

    const cellKey = [workDate, row.sheet_row, colIndex].join(':');
    setSaveError(null);
    setSavingCells((current) => new Set(current).add(cellKey));

    setSheet((current) => {
      if (!current || current.date !== workDate) return current;
      return {
        ...current,
        rows: current.rows.map((candidate) => {
          if (candidate.sheet_row !== row.sheet_row) return candidate;
          const values = [...candidate.values];
          values[colIndex] = newValue;
          return { ...candidate, values };
        }),
      };
    });

    try {
      await api.updateTdoHourlyCell({
        sheet_row: row.sheet_row,
        employee_id: row.employee_id,
        col_index: colIndex,
        value: newValue,
        work_date: workDate,
      });
    } catch (err) {
      setSheet((current) => {
        if (!current || current.date !== workDate) return current;
        return {
          ...current,
          rows: current.rows.map((candidate) => {
            if (candidate.sheet_row !== row.sheet_row) return candidate;
            const values = [...candidate.values];
            values[colIndex] = oldValue;
            return { ...candidate, values };
          }),
        };
      });
      setSaveError(err instanceof Error ? err.message : 'Could not save the hourly entry');
    } finally {
      setSavingCells((current) => {
        const next = new Set(current);
        next.delete(cellKey);
        return next;
      });
    }
  };

  const [deletingRows, setDeletingRows] = useState<Set<number>>(new Set());

  // ── "+ Add Row" (mirrors the AI Team tab's add-row control) ──
  const [showAddForm, setShowAddForm] = useState(false);
  const [addEmployeeId, setAddEmployeeId] = useState('');
  const [addSaving, setAddSaving] = useState(false);

  // The Add Row picker always offers the FULL fixed roster (all 6 members,
  // including one whose row is missing today or who has no login account yet,
  // e.g. Shehbaz). Values encode "id:<accountId>" or "name:<rosterName>".
  const addRowOptions = useMemo(() => {
    const roster = activeSheet?.roster;
    if (roster && roster.length > 0) {
      return roster.map((member) => ({
        value: member.employee_id !== null && member.employee_id !== undefined
          ? `id:${member.employee_id}`
          : `name:${member.name}`,
        label: member.name,
      }));
    }
    // Fallback for an older backend without the roster field
    return employeeOptions.map((option) => ({ value: `id:${option.value}`, label: option.label }));
  }, [activeSheet?.roster, employeeOptions]);

  const handleAddRow = async () => {
    const workDate = activeSheet?.date;
    if (!workDate || !addEmployeeId || addSaving) return;
    setSaveError(null);
    setAddSaving(true);
    try {
      if (addEmployeeId.startsWith('name:')) {
        await api.addTdoHourlyRow({ employee_name: addEmployeeId.slice(5), work_date: workDate });
      } else {
        await api.addTdoHourlyRow({ employee_id: Number(addEmployeeId.replace(/^id:/, '')), work_date: workDate });
      }
      setShowAddForm(false);
      setAddEmployeeId('');
      await fetchData(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not add the hourly row');
    } finally {
      setAddSaving(false);
    }
  };

  const handleDeleteRow = async (row: TdoHourlyRow) => {
    const workDate = activeSheet?.date;
    if (!canManageRows || !workDate) return;
    const employee = row.values[0] || 'this employee';
    if (!window.confirm(`Delete ${employee}'s row for ${formatDate(workDate)}? This removes it from the sheet too.`)) return;

    setSaveError(null);
    setDeletingRows((current) => new Set(current).add(row.sheet_row));
    try {
      await api.deleteTdoHourlyRow({
        sheet_row: row.sheet_row,
        employee_id: row.employee_id,
        work_date: workDate,
      });
      await fetchData(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not delete the hourly row');
    } finally {
      setDeletingRows((current) => {
        const next = new Set(current);
        next.delete(row.sheet_row);
        return next;
      });
    }
  };

  const isSaving = savingCells.size > 0;
  const showInitialLoading = loading && !activeSheet;
  const showInitialError = Boolean(error && !activeSheet);
  const hourlyDates = ([["Today", 0], ["Yesterday", 1], ["7 days ago", 7], ["30 days ago", 30]] as const).map(([label, back]) => {
    const date = addDays(today, -back);
    return { key: label, label, active: selectedDate === date, onSelect: () => setSelectedDate(date) };
  });

  return (
    <div className={`sop-compact-tables flex flex-1 flex-col min-h-0 ${grouped ? "" : "pt-4"}`}>
      <div className={grouped ? "contents" : "mb-3 flex shrink-0 flex-wrap items-center justify-between gap-3"}>
        <TeamToolbar><div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="mr-1 flex min-w-0 items-center gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-dark-text">{formatDate(selectedDate)}</div>
              <div className="text-[10px] text-dark-text3">Daily hourly work log</div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSelectedDate((current) => addDays(current, -1))}
            disabled={isSaving}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-dark-border bg-dark-bg2 text-dark-text3 transition-colors hover:border-indigo-500/30 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-45"
            title="Previous day"
            aria-label="Previous day"
          >
            <ChevronLeft size={15} />
          </button>

          <TemplateDateControls presets={hourlyDates} dateRange={{
            startDate: selectedDate, endDate: "", singleDate: true, maxDate: today,
            presetsInCalendar: true, disabled: isSaving, ariaLabel: "Hourly work log date",
            onChange: date => setSelectedDate(date || today),
          }} />

          <label className="relative flex h-8 min-w-[180px] items-center">
            <Users size={13} className="pointer-events-none absolute left-3 text-dark-text3" />
            <FilterDropdown
              value={selectedEmployee}
              onChange={(event) => setSelectedEmployee(event.target.value)}
              disabled={isSaving || rows.length === 0}
              aria-label="Filter hourly log by employee"
              className="h-8 w-full appearance-none rounded-lg border border-dark-border bg-dark-bg2 pl-8 pr-8 text-xs text-dark-text2 outline-none transition-colors focus:border-indigo-500/50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <option value="">All Employees</option>
              {employeeOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </FilterDropdown>
            <span className="pointer-events-none absolute right-3 text-[9px] text-dark-text3">▼</span>
          </label>
        </div></TeamToolbar>

        <div className="flex items-center gap-3">
          {activeSheet && (
            <TeamToolbar><div className="flex h-8 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3">
              <span className="text-[9px] font-semibold uppercase tracking-wide text-dark-text3">Task entries</span>
              <span className="text-xs font-semibold text-dark-text">{filledSlots}</span>
            </div></TeamToolbar>
          )}
          {lastUpdated && activeSheet && (
            <TeamToolbar><span className="tdo-updated">
              Updated {lastUpdated.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
            </span></TeamToolbar>
          )}
          <TeamToolbar><button
            type="button"
            onClick={() => void fetchData(true)}
            disabled={loading || isSaving}
            className="btn-primary disabled:opacity-50"
            title="Refresh hourly data"
           aria-busy={loading}>
            <RefreshCcw size={11} className={''} />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button></TeamToolbar>
        </div>
      </div>

      {(saveError || (error && activeSheet)) && (
        <div className="mb-3 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
          <span className="flex min-w-0 items-center gap-2">
            <XCircle size={13} className="shrink-0" />
            <span className="truncate">{saveError || error}</span>
          </span>
          {error && (
            <button
              type="button"
              onClick={() => void fetchData(true)}
              className="shrink-0 font-semibold text-red-200 hover:text-white"
            >
              Try again
            </button>
          )}
        </div>
      )}

      {<PageLoadingBoundary loading={!!(showInitialLoading)} skeleton={<BodySkeleton name="Hourly Dashboard" kind="table" labels={[headers[0] || "Employee", ...slotHeaders]} rows={4} />}>{showInitialLoading ? null : showInitialError ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <XCircle className="mb-4 h-12 w-12 text-red-500" />
          <h3 className="mb-2 text-lg font-medium text-dark-text">Error Loading Hourly Log</h3>
          <p className="mb-6 max-w-lg text-sm text-dark-text2">{error}</p>
          <button
            type="button"
            onClick={() => void fetchData(true)}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-white transition-colors hover:bg-indigo-700"
          >
            Try Again
          </button>
        </div>
      ) : !activeSheet || headers.length <= 1 || rows.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <ClipboardList className="mb-4 h-12 w-12 text-dark-text3" />
          <h3 className="mb-2 text-lg font-medium text-dark-text">No Hourly Entries Found</h3>
          <p className="max-w-lg text-sm text-dark-text2">
            No employee rows are available for {formatDate(selectedDate)}.
          </p>
        </div>
      ) : (
        <div className="card flex h-full flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-0 shadow-lg shadow-black/20">
          <div className="custom-scrollbar relative flex-1 overflow-auto">
            <ColorableTable id="HourlyDashboard-1"><table
              className="table-fixed border-collapse text-left text-xs"
              style={{ width: tableWidth, minWidth: tableWidth }}
            >
              <colgroup>
                <col style={{ width: EMPLOYEE_WIDTH }} />
                {slotHeaders.map((header, index) => (
                  <col key={[header, index].join('-')} style={{ width: SLOT_WIDTH }} />
                ))}
                {isAdmin && <col style={{ width: DELETE_WIDTH }} />}
              </colgroup>
              <thead className="sticky top-0 z-40 border-b-2 border-dark-border2 bg-dark-bg2 text-[10px] uppercase tracking-wide text-dark-text3">
                <tr>
                  <th data-sop-align="start" className={'sticky left-0 z-50 bg-dark-bg2 px-2 py-2.5 text-left font-semibold ' + CELL_BORDER}>
                    {headers[0] || 'Employee'}
                  </th>
                  {slotHeaders.map((header, index) => (
                    <th
                      key={[header, index].join('-')}
                      className={'px-2 py-2.5 text-center font-semibold normal-case tracking-normal text-dark-text2 ' + CELL_BORDER}
                    >
                      {header}
                    </th>
                  ))}
                  {canManageRows && (
                    <th className={'px-2 py-2.5 text-center font-semibold ' + CELL_BORDER} aria-label="Delete row" />
                  )}
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => {
                  const employee = row.values[0] || 'Unnamed employee';
                  return (
                    <tr
                      key={[activeSheet.date, row.sheet_row].join('-')}
                      className="group border-b border-dark-border/50 transition-colors hover:bg-dark-bg3/50 h-10"
                    >
                      <td data-sop-align="start" className={'sticky left-0 z-20 bg-dark-bg2 px-2 py-2 align-top transition-colors group-hover:bg-dark-bg3 ' + CELL_BORDER}>
                        <div className="mx-auto grid w-[160px] max-w-full grid-cols-[28px_minmax(0,1fr)] items-center gap-2 text-center">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-[10px] font-bold text-indigo-300">
                            {employee.charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <div className="break-words font-medium text-dark-text" title={employee}>
                              {employee}
                            </div>
                            {!(canEditAll || row.can_edit) && (
                              <div className="mt-1 flex items-center gap-1 text-[9px] text-dark-text3">
                                <LockKeyhole size={9} />
                                Read only
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      {slotHeaders.map((header, slotIndex) => {
                        const colIndex = slotIndex + 1;
                        const cellKey = [activeSheet.date, row.sheet_row, colIndex].join(':');
                        return (
                          <td
                            key={cellKey}
                            className={'p-2 align-top ' + CELL_BORDER}
                          >
                            <HourlyCell
                              value={row.values[colIndex] || ''}
                              canEdit={canEditAll || row.can_edit}
                              saving={savingCells.has(cellKey)}
                              label={[employee, header].join(', ')}
                              onSave={(value) => saveCell(row, colIndex, value)}
                            />
                          </td>
                        );
                      })}
                      {canManageRows && (
                        <td className={'p-2 text-center align-middle ' + CELL_BORDER}>
                          <button
                            type="button"
                            onClick={() => void handleDeleteRow(row)}
                            disabled={deletingRows.has(row.sheet_row)}
                            className="mx-auto flex h-7 w-7 items-center justify-center rounded-md border border-transparent text-dark-text3 opacity-0 transition-all hover:border-red-500/30 hover:bg-red-500/10 hover:text-red-400 group-hover:opacity-100 disabled:opacity-50"
                            title={`Delete ${employee}'s row`}
                           aria-busy={deletingRows.has(row.sheet_row)}>
                            {<Trash2 size={13} />}
                          {deletingRows.has(row.sheet_row) && <span className="sr-only">Working…</span>}</button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table></ColorableTable>
            {/* ── "+ Add Row" — moved inside the scroll area so it scrolls vertically with the table ── */}
            {canManageRows && (
              <div className="sticky left-0 border-t border-dark-border bg-dark-bg2 p-2 z-10 w-full inline-block">
                {!showAddForm ? (
                  <button
                    type="button"
                    onClick={() => setShowAddForm(true)}
                    className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg border border-dashed border-dark-border2 text-dark-text3 hover:text-indigo-400 hover:border-indigo-500/40 hover:bg-indigo-500/5 transition-colors text-[13px] font-medium"
                    title="Add an extra hourly row for a team member"
                  >
                    <Plus className="w-4 h-4" />
                    Add Row
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg bg-indigo-500/[0.03] px-3 py-2">
                    <span className="text-[11px] text-dark-text3">Team member:</span>
                    <FilterDropdown
                      value={addEmployeeId}
                      onChange={(event) => setAddEmployeeId(event.target.value)}
                      disabled={addSaving}
                      autoFocus
                      aria-label="Select the team member for the new hourly row"
                      className="h-8 min-w-[180px] rounded-lg border border-dark-border bg-dark-bg2 px-2.5 text-xs text-dark-text2 outline-none transition-colors focus:border-indigo-500/50 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <option value="">Select member…</option>
                      {addRowOptions.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </FilterDropdown>
                    <button
                      type="button"
                      onClick={() => void handleAddRow()}
                      disabled={!addEmployeeId || addSaving}
                      className="btn-primary disabled:opacity-50"
                    >
                      {addSaving ? 'Adding…' : 'Add'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setShowAddForm(false); setAddEmployeeId(''); }}
                      disabled={addSaving}
                      className="text-xs text-dark-text3 hover:text-dark-text transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between border-t border-dark-border bg-dark-bg2 px-4 py-2.5 text-[11px] text-dark-text3">
            <span>
              <span className="font-medium text-dark-text">{filteredRows.length}</span>{' '}
              {filteredRows.length === 1 ? 'employee' : 'employees'} shown ·{' '}
              <span className="font-medium text-dark-text">{filledSlots}</span>{' '}
              {filledSlots === 1 ? 'task entry' : 'task entries'} · 11 hourly blocks per employee
            </span>
            <span>Synced from Google Sheets · {formatDate(activeSheet.date)}</span>
          </div>
        </div>
      )}</PageLoadingBoundary>}
    </div>
  );
}
