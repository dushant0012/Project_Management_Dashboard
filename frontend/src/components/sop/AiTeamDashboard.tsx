import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { api, type SopTask } from '../../lib/api';
import { DepartmentTaskRows } from './DepartmentTaskRows';
import type { CustomTask } from '../../types/customTasks';
import { ClipboardList, XCircle, ExternalLink, Pencil, Plus, Pin, Check, X, Trash2 } from 'lucide-react';

/**
 * AI Team responsibility sheet â€” shown when the "AI Team" department filter
 * is selected on the TDO SOP Overview tab.
 *
 * Backed by the "AI Team" tab of the Responsibility Tracker Google Sheet
 * (two-way sync: dashboard edits write straight back to the sheet).
 *
 * Columns: Task / Responsibility | Owner | Changes Required | Links | Frequency | Notes
 *  - Task names are fixed; new tasks are added via the "+ Add new task" row.
 *  - Owner / Changes Required / Notes are inline-editable by admins
 *    (auto-save on blur â€” no save button).
 *  - Links renders each URL as a clickable icon; pencil toggles raw editing.
 *  - Frequency: click the badge to pick Custom / Daily / Weekly.
 *    Hourly rows get a pin icon â€” hovering it opens the hourly work log card.
 */

interface RowData {
  sheet_row: number;
  values: string[];
}

interface AiTeamDashboardProps {
  canEdit: boolean; // admin-only editing
  canOpenDetails?: boolean;
  canDeleteTasks?: boolean;
  canViewHourlyLog?: boolean;
  canRefresh?: boolean;
  owner: string;
  frequency: string;
  onFiltersLoaded?: (filters: { owners: string[]; frequencies: string[] }) => void;
  refreshTrigger?: number;
  onLoadingChange?: (loading: boolean) => void;
  onLastUpdatedChange?: (date: Date) => void;
  onOpenSopTask?: (task: SopTask) => void;
  createdTasks?: CustomTask[];
  search?: string;
}

// Column indices in the AI Team sheet (0-based)
const COL_TASK = 0;
const COL_OWNER = 1;
const COL_CHANGES = 2;
const COL_LINKS = 3;
const COL_FREQ = 4;
const COL_NOTES = 5;

// Fixed pixel widths (same deterministic <colgroup> pattern as the main table)
const W_TASK = 300;
const W_OWNER = 230;
const W_CHANGES = 340;
const W_LINKS = 120;
const W_FREQ = 180;
const W_NOTES = 340;
const W_PRIORITY = 110;
const TABLE_WIDTH = W_TASK + W_OWNER + W_CHANGES + W_LINKS + W_FREQ + W_NOTES + W_PRIORITY;

// Owner suggestions (typed values are also allowed).
// Hierarchy: everyone works under Prerna; Yash manages the team.
const OWNER_OPTIONS = [
  'Prerna',
  'Prerna / Yash',
  'Prerna / Yash / Shailesh',
  'Prerna / Yash / Keshav',
  'Prerna / Yash / Abhishek',
  'Prerna / Keshav',
  'Prerna / Abhishek',
];

// The three frequency choices — Custom first, each with its badge color
// (translucent pill style, matching the Priority dropdown UI).
const FREQ_CHOICES = [
  { label: 'Custom', cls: 'bg-red-500/15 text-red-400 border-red-500/25' },
  { label: 'Daily', cls: 'bg-green-500/15 text-green-400 border-green-500/25' },
  { label: 'Weekly', cls: 'bg-blue-500/15 text-blue-400 border-blue-500/25' },
];

const PRIORITY_OPTIONS = ['High', 'Medium', 'Low', 'Urgent'];

function getPriorityColor(pri: string) {
  const p = (pri || '').toLowerCase();
  if (p === 'urgent') return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
  if (p === 'high') return 'bg-orange-500/15 text-orange-300 border-orange-500/30';
  if (p === 'medium') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  if (p === 'low') return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  return 'bg-dark-bg3 text-dark-text2 border-dark-border';
}

/** Inline Priority pill with a dropdown — click to pick High, Medium, Low, Urgent. */
function PriorityDropdown({
  value, options = PRIORITY_OPTIONS, getColor = getPriorityColor, busy, onSave,
}: {
  value: string;
  options?: string[];
  getColor?: (pri: string) => string;
  busy?: boolean;
  onSave: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const display = value || 'Medium';
  const allOptions = options.includes(display) ? options : [display, ...options];

  return (
    <div ref={ref} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        disabled={busy}
        className="group inline-flex items-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3 disabled:opacity-40"
        title={busy ? 'Saving...' : 'Click to change priority'}
      >
        <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide leading-none whitespace-nowrap ${getColor(display)}`}>
          {display}
        </span>
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-56 min-w-[130px] overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-xl shadow-black/40">
          {allOptions.map(opt => (
            <button
              key={opt}
              type="button"
              onClick={() => { setOpen(false); if (opt !== display) onSave(opt); }}
              className="flex w-full items-center justify-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3"
            >
              <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide leading-none whitespace-nowrap ${getColor(opt)}`}>{opt}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Display order = same sequence as the side panel. Tasks not in this list
// (ma'am's extra tasks etc.) appear below, in sheet order.
const PANEL_ORDER = [
  'Content', 'Canva', 'SEO', 'Ads', 'Email / Klaviyo',
  'Work Orders', 'Customer Service', 'W List', 'Out of Stock', 'Reviews',
  'Products', 'Collection', 'Vendor List', 'Listing',
  'Product Errors', 'Security', 'Returns',
  'TDO SOP', 'Product Scraper', 'Product Listing', 'HR', 'Shopify Generator',
  'UI Template', 'Settings',
];
const panelOrderIndex = (task: string): number => {
  const i = PANEL_ORDER.findIndex(p => p.toLowerCase() === (task || '').trim().toLowerCase());
  return i === -1 ? Number.MAX_SAFE_INTEGER : i;
};

// Shared gridline classes so every cell separates cleanly, like a spreadsheet.
const CELL_BORDER = 'border-r border-dark-border/60';

export function AiTeamDashboard({ 
  canEdit, owner, frequency, onFiltersLoaded,
  refreshTrigger, onLoadingChange, onLastUpdatedChange, onOpenSopTask, createdTasks = [], search = '',
  canOpenDetails = true, canDeleteTasks = true, canViewHourlyLog = true, canRefresh = true,
}: AiTeamDashboardProps) {
  const editAccessRef = useRef(canEdit);
  editAccessRef.current = canEdit;
  const refreshAccessRef = useRef(canRefresh);
  refreshAccessRef.current = canRefresh;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<RowData[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [savingCells, setSavingCells] = useState<Set<string>>(new Set());
  const [editingLinks, setEditingLinks] = useState<string | null>(null);
  const [freqMenu, setFreqMenu] = useState<string | null>(null);
  // Hourly log: hover shows a centered preview; click opens the full modal.
  const [hoverRow, setHoverRow] = useState<RowData | null>(null);
  const [pinnedRow, setPinnedRow] = useState<RowData | null>(null);

  // "+ Add new task" inline form
  const [showAddForm, setShowAddForm] = useState(false);
  const [addSaving, setAddSaving] = useState(false);
  const [newTask, setNewTask] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [newFreq, setNewFreq] = useState('');
  const [taskPriorities, setTaskPriorities] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!canEdit) { setEditingLinks(null); setFreqMenu(null); setShowAddForm(false); }
    if (!canViewHourlyLog) { setHoverRow(null); setPinnedRow(null); }
  }, [canEdit, canViewHourlyLog]);

  // Keep latest rows in a ref so blur handlers always see current values
  const rowsRef = useRef<RowData[]>(rows);
  rowsRef.current = rows;

  // Side-panel display order; unknown tasks sink below in sheet order
  const sortedRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter(row => !query || row.values.join(' ').toLowerCase().includes(query)).sort((a, b) => {
      const ia = panelOrderIndex(a.values[COL_TASK]);
      const ib = panelOrderIndex(b.values[COL_TASK]);
      if (ia !== ib) return ia - ib;
      return a.sheet_row - b.sheet_row;
    });
  }, [rows, search]);

  const fetchData = useCallback(async (refresh = false) => {
    setLoading(true);
    onLoadingChange?.(true);
    setError(null);
    try {
      const res = await api.getAiTeamSheet({
        owner: owner || undefined,
        frequency: frequency || undefined,
        refresh: (refresh && refreshAccessRef.current) || undefined,
      });
      setHeaders(res.headers);
      setRows(res.rows);
      
      const now = new Date();
      setLastUpdated(now);
      onLastUpdatedChange?.(now);
      
      onFiltersLoaded?.(res.filters);
    } catch (err: any) {
      setError(err.message || 'Failed to load AI Team sheet');
    } finally {
      setLoading(false);
      onLoadingChange?.(false);
    }
  }, [owner, frequency, onLoadingChange, onLastUpdatedChange, onFiltersLoaded]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (refreshTrigger && refreshTrigger > 0) {
      fetchData(true);
    }
  }, [refreshTrigger, fetchData]);

  // Fetch task priorities once on mount
  useEffect(() => {
    api.getTdoSopPriorities()
      .then(res => setTaskPriorities(res.priorities || {}))
      .catch(() => { /* optional */ });
  }, []);

  // â”€â”€ Auto-save an editable cell back to the sheet (on blur) â”€â”€â”€â”€â”€â”€
  const saveCell = async (sheetRow: number, colIndex: number, newValue: string) => {
    if (!editAccessRef.current) return;
    const row = rowsRef.current.find(r => r.sheet_row === sheetRow);
    const oldValue = row?.values[colIndex] ?? '';
    if (newValue === oldValue) return;

    const cellKey = `${sheetRow}-${colIndex}`;
    setSavingCells(prev => new Set(prev).add(cellKey));

    // Optimistic update
    setRows(prev => prev.map(r => {
      if (r.sheet_row !== sheetRow) return r;
      const values = [...r.values];
      values[colIndex] = newValue;
      return { ...r, values };
    }));

    try {
      await api.updateAiTeamCell({ sheet_row: sheetRow, col_index: colIndex, value: newValue });
    } catch (err) {
      console.error('Failed to save cell:', err);
      // Revert on failure
      setRows(prev => prev.map(r => {
        if (r.sheet_row !== sheetRow) return r;
        const values = [...r.values];
        values[colIndex] = oldValue;
        return { ...r, values };
      }));
      alert('Failed to save. Please try again.');
    } finally {
      setSavingCells(prev => {
        const next = new Set(prev);
        next.delete(cellKey);
        return next;
      });
    }
  };

  // â”€â”€ Delete a task row from the sheet (with confirm), then reload â”€â”€
  const handleDeleteRow = async (row: RowData) => {
    if (!editAccessRef.current) return;
    const task = row.values[COL_TASK] || 'this task';
    if (!window.confirm(`Delete "${task}"? This removes the row from the sheet too.`)) return;

    const cellKey = `${row.sheet_row}-delete`;
    setSavingCells(prev => new Set(prev).add(cellKey));
    try {
      await api.deleteAiTeamRow({ sheet_row: row.sheet_row });
      await fetchData(true);
    } catch (err) {
      console.error('Failed to delete row:', err);
      alert('Failed to delete. Please try again.');
    } finally {
      setSavingCells(prev => {
        const next = new Set(prev);
        next.delete(cellKey);
        return next;
      });
    }
  };

  // â”€â”€ Add a new task row to the sheet, then reload â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const handleAddRow = async () => {
    if (!editAccessRef.current) return;
    const task = newTask.trim();
    if (!task) {
      alert('Please enter a task name.');
      return;
    }
    setAddSaving(true);
    try {
      await api.addAiTeamRow({ task, owner: newOwner.trim(), frequency: newFreq });
      setShowAddForm(false);
      setNewTask('');
      setNewOwner('');
      setNewFreq('');
      await fetchData(true);
    } catch (err) {
      console.error('Failed to add row:', err);
      alert('Failed to add task. Please try again.');
    } finally {
      setAddSaving(false);
    }
  };

  const handlePriorityChange = async (row: RowData, newValue: string) => {
    if (!editAccessRef.current) return;
    const taskName = row.values[COL_TASK] || '';
    const key = taskName.trim().toLowerCase();
    const oldValue = taskPriorities[key] || 'Medium';
    if (newValue === oldValue) return;

    setTaskPriorities(prev => ({ ...prev, [key]: newValue }));

    const priCol = headers.findIndex(h => (h || '').toLowerCase().includes('priority'));
    const targetCol = priCol >= 0 ? priCol : 6;
    const cellKey = `${row.sheet_row}-${targetCol}`;

    setSavingCells(prev => new Set(prev).add(cellKey));
    try {
      await api.updateTdoSopTextCell({
        sheet_row: row.sheet_row,
        col_index: targetCol,
        value: newValue
      });
    } catch (err) {
      console.error('Failed to update priority:', err);
      setTaskPriorities(prev => ({ ...prev, [key]: oldValue }));
      alert('Failed to update priority. Please try again.');
    } finally {
      setSavingCells(prev => {
        const next = new Set(prev);
        next.delete(cellKey);
        return next;
      });
    }
  };

  const getFreqColor = (freq: string) => {
    const f = freq.toLowerCase();
    if (f.includes('custom')) return 'bg-red-500/15 text-red-400 border-red-500/25';
    if (f.includes('hour')) return 'bg-amber-500/15 text-amber-400 border-amber-500/25';
    if (f.includes('daily')) return 'bg-green-500/15 text-green-400 border-green-500/25';
    if (f.includes('week')) return 'bg-blue-500/15 text-blue-400 border-blue-500/25';
    if (f.includes('month')) return 'bg-purple-500/15 text-purple-400 border-purple-500/25';
    if (f.includes('need')) return 'bg-red-500/15 text-red-400 border-red-500/25';
    if (/monday|tuesday|wednesday|thursday|friday|saturday|sunday/.test(f)) return 'bg-cyan-500/15 text-cyan-400 border-cyan-500/25';
    return 'bg-dark-bg3 text-dark-text2 border-dark-border';
  };

  // Split a Links cell into individual URLs (space / comma / newline separated)
  const parseLinks = (raw: string): string[] =>
    (raw || '')
      .split(/[\s,]+/)
      .map(s => s.trim())
      .filter(s => /^https?:\/\//i.test(s));

  // â”€â”€ Owner cell: editable combo â€” type anything OR pick a suggestion â”€â”€
  const renderOwnerCell = (row: RowData) => {
    const value = row.values[COL_OWNER] || '';
    const cellKey = `${row.sheet_row}-${COL_OWNER}`;
    const isSaving = savingCells.has(cellKey);

    if (!canEdit) {
      if (!value) return null;
      return (
        <div className="truncate text-dark-text2" title={value}>{value.split(/[,;/\n]|\sand\s/).map(name => name.trim()).filter(Boolean).join(" · ")}</div>
      );
    }

    return (
      <input
        key={`owner-${row.sheet_row}-${value}`}
        type="text"
        list="ai-owner-options"
        defaultValue={value}
        placeholder="Type or pick ownerâ€¦"
        disabled={isSaving}
        onBlur={(e) => saveCell(row.sheet_row, COL_OWNER, e.target.value.trim())}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            e.currentTarget.value = value; // revert, blur becomes a no-op
            e.currentTarget.blur();
          }
        }}
        className={`w-full bg-transparent border border-transparent hover:border-dark-border2 hover:bg-dark-bg3/40 focus:border-indigo-500/50 focus:bg-dark-bg3 text-dark-text2 text-[13px] rounded-lg px-2 py-1.5 -mx-2 focus:outline-none cursor-text transition-colors placeholder:text-dark-text3/40 ${isSaving ? 'opacity-50' : ''}`}
        title={value || 'Type a name or pick from the list â€” saves automatically'}
      />
    );
  };

  // â”€â”€ Inline-editable text cell (Changes Required / Notes) â”€â”€â”€â”€â”€â”€â”€â”€
  // Looks like plain text (matching the main tracker); a subtle box appears
  // on hover, and an indigo focus ring while editing. Saves on click-away.
  const renderEditableCell = (row: RowData, colIndex: number, placeholder: string) => {
    const value = row.values[colIndex] || '';
    const cellKey = `${row.sheet_row}-${colIndex}`;
    const isSaving = savingCells.has(cellKey);

    if (!canEdit) {
      return (
        <div className="truncate" title={value}>{value}</div>
      );
    }

    return (
      <div
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        onBlur={(e) => saveCell(row.sheet_row, colIndex, (e.currentTarget.textContent || '').trim())}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.currentTarget as HTMLElement).blur();
        }}
        className={`block w-full truncate leading-4 focus:whitespace-pre-line focus:break-words focus:overflow-visible min-h-[26px] outline-none rounded-lg px-2 py-1 -mx-2 cursor-text
          text-dark-text border border-transparent
          hover:border-dark-border2 hover:bg-dark-bg3/40
          focus:bg-dark-bg3 focus:border-indigo-500/60 focus:shadow-[0_0_0_3px_rgba(99,102,241,0.12)]
          transition-all duration-150
          empty:before:content-[attr(data-placeholder)] empty:before:text-dark-text3/40 empty:before:italic
          ${isSaving ? 'opacity-50' : ''}`}
        title="Click to edit â€” saves automatically"
      >
        {value}
      </div>
    );
  };

  // â”€â”€ Links cell: icons for everyone, pencil-to-edit for admins â”€â”€â”€
  const renderLinksCell = (row: RowData) => {
    const value = row.values[COL_LINKS] || '';
    const cellKey = `${row.sheet_row}-${COL_LINKS}`;
    const isSaving = savingCells.has(cellKey);
    const isEditing = editingLinks === cellKey;
    const links = parseLinks(value);

    if (isEditing) {
      return (
        <div
          contentEditable
          suppressContentEditableWarning
          ref={(el) => el?.focus()}
          onBlur={(e) => {
            setEditingLinks(null);
            saveCell(row.sheet_row, COL_LINKS, (e.currentTarget.textContent || '').trim());
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') (e.currentTarget as HTMLElement).blur();
          }}
          className="whitespace-pre-line break-all leading-relaxed text-[11px] outline-none rounded-lg px-2 py-1.5 bg-dark-bg3 ring-1 ring-indigo-500/50"
          title="Paste link(s), separated by space or newline â€” saves on click-away"
        >
          {value}
        </div>
      );
    }

    return (
      <div className={`flex items-center flex-wrap gap-1.5 ${isSaving ? 'opacity-50' : ''}`}>
        {links.map((url, i) => (
          <a
            key={`${url}-${i}`}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="w-7 h-7 flex items-center justify-center rounded-md bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 hover:text-indigo-300 hover:border-indigo-500/40 transition-colors"
            title={url}
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        ))}
        {canEdit && (
          <button
            onClick={() => setEditingLinks(cellKey)}
            className="w-7 h-7 flex items-center justify-center rounded-md border border-dashed border-dark-border2 text-dark-text3 hover:text-indigo-400 hover:border-indigo-500/40 hover:bg-indigo-500/5 transition-colors"
            title={links.length === 0 ? 'Add link' : 'Edit links'}
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  };

  // â”€â”€ Hourly work log content (shared by hover card + modal) â”€â”€â”€â”€â”€â”€
  // Data source: hourly log sheet â€” wiring pending; the structure below is
  // ready so it fills in as soon as the sheet is connected.
  const renderHourlyContent = (row: RowData, onClose?: () => void) => {
    const ownerName = row.values[COL_OWNER] || 'â€”';
    const hourlyLog: { hour: string; doing: string; interruptions: string }[] = [];

    const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

    return (
      <>
        {/* Header â€” Freshdesk-detail style */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-dark-border bg-dark-bg3/50">
          <div>
            <div className="text-sm font-semibold text-dark-text">Hourly Work Log</div>
            <div className="text-[11px] text-dark-text3 mt-0.5">{row.values[COL_TASK]} Â· {ownerName} Â· {today}</div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none whitespace-nowrap ${getFreqColor('Hourly')}`}>
              Hourly
            </span>
            {onClose && (
              <button
                onClick={onClose}
                className="w-7 h-7 flex items-center justify-center rounded-md text-dark-text3 hover:text-dark-text hover:bg-dark-bg3 transition-colors"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* The three columns â€” always visible */}
        <ColorableTable id="AiTeamDashboard-1"><table className="w-full text-xs">
          <thead className="text-[10px] uppercase tracking-wide text-dark-text3 border-b border-dark-border bg-dark-bg2">
            <tr>
              <th className="px-2 py-2.5 text-left font-semibold w-[140px]">Hour Block</th>
              <th className="px-2 py-2.5 text-left font-semibold">Doing</th>
              <th className="px-2 py-2.5 text-left font-semibold w-[150px]">Interruptions</th>
            </tr>
          </thead>
          <tbody>
            {hourlyLog.length === 0 ? (
              [0, 1, 2, 3].map(i => (
                <tr key={i} className="border-b border-dark-border/50 last:border-0 h-10">
                  <td className="px-2 py-2 text-dark-text3/40">â€”</td>
                  <td className="px-2 py-2 text-dark-text3/40">â€”</td>
                  <td className="px-2 py-2 text-dark-text3/40">â€”</td>
                </tr>
              ))
            ) : (
              hourlyLog.map((h, i) => (
                <tr key={i} className="border-b border-dark-border/50 last:border-0 h-10">
                  <td className="px-2 py-2 whitespace-nowrap text-dark-text2">{h.hour}</td>
                  <td className="px-2 py-2 text-dark-text2">{h.doing}</td>
                  <td className="px-2 py-2 text-dark-text3">{h.interruptions}</td>
                </tr>
              ))
            )}
          </tbody>
        </table></ColorableTable>

        {hourlyLog.length === 0 && (
          <div className="px-5 py-3 border-t border-dark-border bg-dark-bg3/30 text-center">
            <p className="text-[11px] text-dark-text3">
              Hourly log sheet is not connected yet â€” data will fill in here once linked.
            </p>
          </div>
        )}
      </>
    );
  };


  // â”€â”€ Frequency cell: colored badge; click â†’ 3 colored choices â”€â”€â”€â”€
  const rowToSopTask = (row: RowData): SopTask => {
    const task = row.values[COL_TASK] || `AI Team Task ${row.sheet_row}`;
    const ownerName = row.values[COL_OWNER] || 'Unassigned';
    const often = row.values[COL_FREQ] || 'Custom';
    const descriptionParts = [
      row.values[COL_CHANGES] ? `Changes required:\n${row.values[COL_CHANGES]}` : '',
      row.values[COL_LINKS] ? `Links:\n${row.values[COL_LINKS]}` : '',
      row.values[COL_NOTES] ? `Notes:\n${row.values[COL_NOTES]}` : '',
    ].filter(Boolean);

    return {
      sheet_row: row.sheet_row,
      task,
      description: descriptionParts.join('\n\n') || 'No description in this AI Team row.',
      owner: ownerName,
      spot_checker: '',
      often,
      length: '',
      daily: often.toLowerCase().includes('daily'),
      priority: 'medium',
      status: { owner: null, status: 'open', done: false, done_at: null, done_by: null },
      subtasks: [],
    };
  };

  const renderFreqCell = (row: RowData) => {
    const value = row.values[COL_FREQ] || '';
    const cellKey = `${row.sheet_row}-${COL_FREQ}`;
    const isSaving = savingCells.has(cellKey);
    const isMenuOpen = freqMenu === cellKey;
    const isHourly = value.toLowerCase().includes('hour');

    const badge = value ? (
      <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none whitespace-nowrap ${getFreqColor(value)}`}>
        {value}
      </span>
    ) : null;

    return (
      <div className="relative">
        <div className={`flex items-center gap-1.5 ${isSaving ? 'opacity-50' : ''}`}>
          {canEdit ? (
            <button
              onClick={() => setFreqMenu(isMenuOpen ? null : cellKey)}
              className="group inline-flex items-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3"
              title="Change frequency"
            >
              {badge || (
                <span className="inline-flex justify-center rounded-md border border-dashed border-dark-border2 px-2 py-1 text-[10px] font-bold leading-none whitespace-nowrap text-dark-text3 transition-colors group-hover:border-indigo-500/40 group-hover:text-indigo-400">
                  Set frequency
                </span>
              )}
            </button>
          ) : badge}

          {/* Pin: hover previews the hourly work log; click opens it as a modal */}
          {isHourly && canViewHourlyLog && (
            <button
              onMouseEnter={() => setHoverRow(row)}
              onMouseLeave={() => setHoverRow(null)}
              onClick={() => { setHoverRow(null); setPinnedRow(row); }}
              className={`w-7 h-7 flex items-center justify-center rounded-md border transition-colors ${
                pinnedRow?.sheet_row === row.sheet_row
                  ? 'bg-amber-500/25 border-amber-500/50 text-amber-300'
                  : 'bg-amber-500/10 border-amber-500/20 text-amber-400 hover:text-amber-300 hover:border-amber-500/40'
              }`}
              title="Hover to preview · click to open the hourly log"
            >
              <Pin className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Frequency picker: the three colored options */}
        {isMenuOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setFreqMenu(null)} />
            <div className="absolute left-0 top-full z-50 mt-1 flex min-w-[150px] flex-col gap-1 rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-xl shadow-black/40">
              {FREQ_CHOICES.map(f => (
                <button
                  key={f.label}
                  onClick={() => {
                    setFreqMenu(null);
                    saveCell(row.sheet_row, COL_FREQ, f.label);
                  }}
                  className="flex w-full items-center justify-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3"
                >
                  <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none whitespace-nowrap ${f.cls}`}>
                    {f.label}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    );
  };

  // â”€â”€ States: loading / error / empty â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (loading && rows.length === 0 && createdTasks.length === 0) {
    return <PageLoadingBoundary compact loading={!!(loading && rows.length === 0 && createdTasks.length === 0)} skeleton={(
      <BodySkeleton name="Ai Team Dashboard" kind="table" labels={["Task","Owner","Priority","Status"]} rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  if (error && rows.length === 0 && createdTasks.length === 0) {
    return <PageLoadingBoundary compact loading={!!(loading && rows.length === 0 && createdTasks.length === 0)} skeleton={(
      <BodySkeleton name="Ai Team Dashboard" kind="table" labels={["Task","Owner","Priority","Status"]} rows={4} />
    )}>{(
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
        <XCircle className="w-12 h-12 text-red-500 mb-4" />
        <h3 className="text-lg font-medium text-dark-text mb-2">Error Loading Data</h3>
        <p className="text-dark-text2 mb-6">{error}</p>
        <button
          onClick={() => fetchData(true)}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors"
        >
          Try Again
        </button>
      </div>
    )}</PageLoadingBoundary>;
  }

  if (rows.length === 0 && createdTasks.length === 0) {
    return <PageLoadingBoundary compact loading={!!(loading && rows.length === 0 && createdTasks.length === 0)} skeleton={(
      <BodySkeleton name="Ai Team Dashboard" kind="table" labels={["Task","Owner","Priority","Status"]} rows={4} />
    )}>{(
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
        <ClipboardList className="w-12 h-12 text-dark-text3 mb-4" />
        <h3 className="text-lg font-medium text-dark-text mb-2">No Tasks Found</h3>
        <p className="text-dark-text2">Try adjusting your filters.</p>
      </div>
    )}</PageLoadingBoundary>;
  }

  return <PageLoadingBoundary compact loading={!!(loading && rows.length === 0 && createdTasks.length === 0)} skeleton={(
      <BodySkeleton name="Ai Team Dashboard" kind="table" labels={["Task","Owner","Priority","Status"]} rows={4} />
    )}>{(
    <div className="flex-1 flex flex-col min-h-0">
      {/* Shared suggestion list for Owner inputs */}
      <datalist id="ai-owner-options">
        {OWNER_OPTIONS.map(o => (
          <option key={o} value={o} />
        ))}
      </datalist>

      <div className="card p-0 overflow-hidden flex flex-col h-full bg-dark-bg2 border border-dark-border rounded-xl shadow-lg shadow-black/20">
        {error && <div role="alert" className="border-b border-amber-500/20 bg-amber-500/5 px-4 py-2 text-xs text-dark-text2">The AI Team sheet could not be refreshed. {error} <button onClick={() => fetchData(true)} className="ml-2 text-dark-accent underline">Retry</button></div>}
        <div className="flex-1 overflow-auto custom-scrollbar relative">
          <ColorableTable id="AiTeamDashboard-2"><table className="text-xs text-left border-collapse table-fixed" style={{ width: TABLE_WIDTH, minWidth: '100%' }}>
            <colgroup>
              <col style={{ width: W_TASK }} />
              <col style={{ width: W_OWNER }} />
              <col style={{ width: W_CHANGES }} />
              <col style={{ width: W_LINKS }} />
              <col style={{ width: W_FREQ }} />
              <col style={{ width: W_NOTES }} />
              <col style={{ width: W_PRIORITY }} />
            </colgroup>
            <thead className="text-[10px] text-dark-text3 uppercase tracking-wide bg-dark-bg2 sticky top-0 z-40 border-b-2 border-dark-border2">
              <tr>
                <th data-sop-align="start" className={`px-2 py-2.5 font-semibold text-left sticky left-0 bg-dark-bg2 z-50 ${CELL_BORDER}`}>
                  {headers[COL_TASK] || 'Task / Responsibility'}
                </th>
                <th data-sop-align="start" className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>{headers[COL_OWNER] || 'Owner'}</th>
                <th data-sop-align="start" className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>{headers[COL_CHANGES] || 'Changes Required'}</th>
                <th className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>{headers[COL_LINKS] || 'Links'}</th>
                <th className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>{headers[COL_FREQ] || 'Frequency'}</th>
                <th data-sop-align="start" className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>{headers[COL_NOTES] || 'Notes'}</th>
                <th className={`px-2 py-2.5 font-semibold text-left ${CELL_BORDER}`}>Priority</th>
              </tr>
            </thead>
            <tbody>
              <DepartmentTaskRows
                tasks={createdTasks}
                columns={['task', 'owner', 'empty', 'empty', 'frequency', 'description', 'priority']}
                departmentName="AI Team"
                canEdit={canEdit} canOpenDetails={canOpenDetails} canDelete={canDeleteTasks}
                onUpdateTask={async (taskId, patch) => {
                  if (!editAccessRef.current) return;
                  await api.customTasks.update(taskId, patch);
                  window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
                }}
              />
              {loading && (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-8 text-center bg-dark-bg3/10 border-b border-dark-border"
                  >
                    <BodySkeleton name="Ai Team Dashboard" kind="table" labels={["Task","Owner","Priority","Status"]} rows={4} />
                  </td>
                </tr>
              )}
              {sortedRows.map((row) => (
                <tr key={`ai-row-${row.sheet_row}`} className="group hover:bg-dark-bg3/50 border-b border-dark-border/50 transition-colors h-10">
                  <td data-sop-align="start" className={`px-2 py-2 align-top font-medium text-xs text-dark-text sticky left-0 bg-dark-bg2 group-hover:bg-dark-bg3 z-20 transition-colors ${CELL_BORDER}`}>
                    {onOpenSopTask && canOpenDetails ? (
                      <button
                        type="button"
                        onClick={(event) => { event.stopPropagation(); onOpenSopTask(rowToSopTask(row)); }}
                        className="break-words text-left font-semibold text-dark-text transition-colors hover:text-indigo-400"
                        title={row.values[COL_TASK]}
                      >
                        {row.values[COL_TASK] || `AI Team Task ${row.sheet_row}`}
                      </button>
                    ) : (
                      <div className="break-words" title={row.values[COL_TASK]}>{row.values[COL_TASK]}</div>
                    )}
                  </td>
                  <td data-sop-align="start" className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                    {renderOwnerCell(row)}
                  </td>
                  <td data-sop-align="start" className={`px-2 py-2 align-top text-dark-text2 ${CELL_BORDER}`}>
                    {renderEditableCell(row, COL_CHANGES, canEdit ? 'Add changes required…' : '')}
                  </td>
                  <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                    {renderLinksCell(row)}
                  </td>
                  <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                    {renderFreqCell(row)}
                  </td>
                  <td data-sop-align="start" className={`px-2 py-2 align-top text-dark-text2 ${CELL_BORDER}`}>
                    <div className="flex items-start gap-2">
                      <div className="flex-1 min-w-0">
                        {renderEditableCell(row, COL_NOTES, canEdit ? 'Add notes…' : '')}
                      </div>
                      {canEdit && (
                        <button
                          onClick={() => handleDeleteRow(row)}
                          disabled={savingCells.has(`${row.sheet_row}-delete`)}
                          className="opacity-0 group-hover:opacity-100 w-7 h-7 flex items-center justify-center rounded-md border border-transparent text-dark-text3 hover:text-red-400 hover:border-red-500/30 hover:bg-red-500/10 transition-all shrink-0 disabled:opacity-50"
                          title="Delete this task"
                         aria-busy={savingCells.has(`${row.sheet_row}-delete`)}>
                          {<Trash2 className="w-3.5 h-3.5" />}
                        {savingCells.has(`${row.sheet_row}-delete`) && <span className="sr-only">Working…</span>}</button>
                      )}
                    </div>
                  </td>
                  <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                    {(() => {
                      const key = (row.values[COL_TASK] || '').trim().toLowerCase();
                      const currentPri = taskPriorities[key] || 'Medium';
                      const priCol = headers.findIndex(h => (h || '').toLowerCase().includes('priority'));
                      const targetCol = priCol >= 0 ? priCol : 6;
                      const isSaving = savingCells.has(`${row.sheet_row}-${targetCol}`);
                      return canEdit ? (
                        <PriorityDropdown
                          value={currentPri}
                          options={PRIORITY_OPTIONS}
                          getColor={getPriorityColor}
                          busy={isSaving}
                          onSave={(val) => handlePriorityChange(row, val)}
                        />
                      ) : (
                        <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide leading-none whitespace-nowrap ${getPriorityColor(currentPri)}`}>
                          {currentPri}
                        </span>
                      );
                    })()}
                  </td>
                </tr>
              ))}

              {/* ——— "+ Add new task" (admins): button ⇌ inline form ————— */}
              {canEdit && !showAddForm && (
                <tr>
                  <td colSpan={7} className="p-3">
                    <button
                      onClick={() => setShowAddForm(true)}
                      className="w-full flex items-center justify-center gap-2 py-3 rounded-lg border border-dashed border-dark-border2 text-dark-text3 hover:text-indigo-400 hover:border-indigo-500/40 hover:bg-indigo-500/5 transition-colors text-[13px] font-medium"
                      title="Add a new task row"
                    >
                      <Plus className="w-4 h-4" />
                      Add new task
                    </button>
                  </td>
                </tr>
              )}
              {canEdit && showAddForm && (
                <tr className="bg-indigo-500/[0.03] border-b border-dark-border/50 h-10">
                  <td className={`px-2 py-2 align-top sticky left-0 bg-dark-bg2 z-20 ${CELL_BORDER}`}>
                    <input
                      type="text"
                      value={newTask}
                      onChange={(e) => setNewTask(e.target.value)}
                      placeholder="Task nameâ€¦"
                      autoFocus
                      onKeyDown={(e) => { if (e.key === 'Enter') handleAddRow(); }}
                      className="w-full bg-dark-bg border border-dark-border2 focus:border-indigo-500/60 text-dark-text text-[13px] font-medium rounded-lg px-3 py-2 focus:outline-none placeholder:text-dark-text3/40"
                    />
                  </td>
                  <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                    <input
                      type="text"
                      list="ai-owner-options"
                      value={newOwner}
                      onChange={(e) => setNewOwner(e.target.value)}
                      placeholder="Ownerâ€¦"
                      className="w-full bg-dark-bg border border-dark-border2 focus:border-indigo-500/60 text-dark-text2 text-[13px] rounded-lg px-3 py-2 focus:outline-none placeholder:text-dark-text3/40"
                    />
                  </td>
                  <td className={`px-2 py-2 align-top text-xs text-dark-text3/50 italic ${CELL_BORDER}`}>
                    Fill in after adding
                  </td>
                  <td className={`px-2 py-2 align-top text-xs text-dark-text3/50 italic ${CELL_BORDER}`}>
                    â€”
                  </td>
                  <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                    <div className="flex flex-wrap gap-1.5">
                      {FREQ_CHOICES.map(f => (
                        <button
                          key={f.label}
                          onClick={() => setNewFreq(newFreq === f.label ? '' : f.label)}
                          className={`inline-flex items-center rounded-full font-medium border whitespace-nowrap transition-all ${f.label === 'Custom' ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[12px]'} ${f.cls} ${newFreq === f.label ? 'ring-1 ring-white/40 scale-[1.04]' : 'opacity-50 hover:opacity-100'}`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </td>
                  <td className={`px-2 py-2 align-top ${CELL_BORDER}`}>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleAddRow}
                        disabled={addSaving}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[12px] font-medium transition-colors disabled:opacity-50"
                       aria-busy={addSaving}>
                        {<Check className="w-3.5 h-3.5" />}
                        {addSaving ? 'Savingâ€¦' : 'Save'}
                      </button>
                      <button
                        onClick={() => { setShowAddForm(false); setNewTask(''); setNewOwner(''); setNewFreq(''); }}
                        disabled={addSaving}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-dark-border2 text-dark-text3 hover:text-dark-text2 hover:bg-dark-bg3 text-[12px] font-medium transition-colors disabled:opacity-50"
                      >
                        <X className="w-3.5 h-3.5" />
                        Cancel
                      </button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table></ColorableTable>
        </div>

        {/* Footer: summary (same pattern as the main tracker table) */}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-dark-border bg-dark-bg2 shrink-0 text-[11px] text-dark-text3">
          <span>
            <span className="font-medium text-dark-text">{sortedRows.length + createdTasks.length}</span> {sortedRows.length + createdTasks.length === 1 ? 'task' : 'tasks'} Â· AI Team
          </span>
          <span className="text-dark-text3">Synced from Google Sheets</span>
        </div>
      </div>

      {/* â”€â”€ Hourly log: centered hover preview (pointer-events off so it
             follows the pin's hover state without flicker) â”€â”€ */}
      {canViewHourlyLog && hoverRow && !pinnedRow && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center px-6 pointer-events-none">
          <div className="w-[700px] max-w-[90vw] max-h-[80vh] overflow-hidden rounded-xl border border-dark-border2 bg-dark-bg2 shadow-2xl shadow-black/70">
            {renderHourlyContent(hoverRow)}
          </div>
        </div>
      )}

      {/* â”€â”€ Hourly log: full modal (click) â€” Freshdesk-detail style â”€â”€ */}
      {canViewHourlyLog && pinnedRow && (
        <div
          className="tdo-dialog-scrim fixed inset-0 z-[100] bg-black/60 backdrop-blur-[2px] flex items-start justify-center pt-[6vh] px-6 pb-6"
          onClick={() => setPinnedRow(null)}
        >
          <div
            className="w-[840px] max-w-[95vw] max-h-[88vh] overflow-y-auto custom-scrollbar rounded-xl border border-dark-border2 bg-dark-bg2 shadow-2xl shadow-black/70"
            onClick={(e) => e.stopPropagation()}
          >
            {renderHourlyContent(pinnedRow, () => setPinnedRow(null))}
          </div>
        </div>
      )}
    </div>
  )}</PageLoadingBoundary>;
}

