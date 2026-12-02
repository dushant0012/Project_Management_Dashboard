import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { PageLoadingBoundary } from '../ui/PageLoadingBoundary';
import {
  RefreshCcw, XCircle, ClipboardList, ExternalLink,
  BarChart3, MessageCircleQuestion, AlertTriangle,
} from 'lucide-react';
import { AddColumnHeader, DeletableColumnHeader } from '../InlineSheetColumnControls';

/**
 * Customer Service Insights — TDO SOP dashboard (Customer Service dept view)
 * -------------------------------------------------------------------------
 * Standalone view fed live from the "Freshdesk Manager Log" Google Sheet:
 *   • KPI row 1 — "Common Issues Summary" tab: ticket counts by category.
 *   • KPI row 2 — "Repeat Questions" tab: the most-repeated customer
 *     questions with their suggested answers.
 *   • Table     — "Issues & Anomalies" tab: detected issues, root cause,
 *     suggested fix, ticket link and status.
 * The backend always serves the latest analysis run, so numbers never
 * duplicate across repeated runs of the same day.
 */

interface CommonIssue { category: string; count: number }
interface RepeatQuestion { rank: number; category: string; question: string; answer: string; count: number }
interface IssueRow {
  run_timestamp: string;
  date: string;
  tag: string;
  item: string;
  cause: string;
  suggested_fix: string;
  ticket_link: string;
  status: string;
  values?: string[];
  [key: string]: any;
}
interface IssueColumn { name: string; col_index: number; letter?: string }
interface InsightsResponse {
  spreadsheet_id: string;
  common_issues: CommonIssue[];
  common_issues_total: number;
  common_issues_run: string;
  repeat_questions: RepeatQuestion[];
  repeat_questions_run: string;
  issues_columns?: IssueColumn[];
  issues: IssueRow[];
  issues_run: string;
}

interface Props {
  canEdit?: boolean;
  dateParams?: { days?: number; date_from?: string; date_to?: string };
  refreshTrigger?: number;
  onLoadingChange?: (loading: boolean) => void;
  onLastUpdatedChange?: (updatedAt: Date | null) => void;
}

// Accent palette cycled across the category KPI cards (company standard:
// `card` + coloured top border, uppercase label, bold number).
const KPI_ACCENTS = [
  'border-rose-500',
  'border-blue-500',
  'border-amber-500',
  'border-purple-500',
  'border-emerald-500',
  'border-cyan-500',
  'border-pink-500',
  'border-indigo-500',
];

// Tag → badge colour for the Issues & Anomalies table.
const tagBadge = (tag: string) => {
  const t = (tag || '').toLowerCase();
  if (t.includes('inventory')) return 'bg-green-600 text-white border-green-700';
  if (t.includes('security')) return 'bg-red-600 text-white border-red-700';
  if (t.includes('refund')) return 'bg-red-600 text-white border-red-700';
  if (t.includes('pricing')) return 'bg-blue-600 text-white border-blue-700';
  if (t.includes('shipping')) return 'bg-cyan-900/40 text-cyan-400 border-cyan-800';
  return 'bg-dark-bg3 text-dark-text2 border-dark-border2';
};

const repeatQuestionTagBadge = (tag: string) => {
  const t = (tag || '').toLowerCase();
  if (t.includes('inventory')) return 'bg-emerald-900/40 text-emerald-400 border-emerald-800';
  return tagBadge(tag);
};

const statusBadge = (status: string) => {
  const s = (status || '').toLowerCase();
  if (s.includes('resolved') || s.includes('fixed') || s.includes('done') || s.includes('closed'))
    return 'bg-green-600 text-white border-green-700';
  if (s.includes('progress')) return 'bg-blue-600 text-white border-blue-700';
  if (s.includes('hold')) return 'bg-amber-900/40 text-amber-400 border-amber-800';
  if (s.includes('open') || s.includes('pending')) return 'bg-red-600 text-white border-red-700';
  return 'bg-dark-bg3 text-dark-text2 border-dark-border2';
};

const ISSUE_FALLBACK_COLUMNS: IssueColumn[] = [
  { name: 'Run Timestamp', col_index: 0, letter: 'A' },
  { name: 'Date', col_index: 1, letter: 'B' },
  { name: 'Tag', col_index: 2, letter: 'C' },
  { name: 'Item', col_index: 3, letter: 'D' },
  { name: 'Cause', col_index: 4, letter: 'E' },
  { name: 'Suggested Fix', col_index: 5, letter: 'F' },
  { name: 'Ticket Link', col_index: 6, letter: 'G' },
  { name: 'Status', col_index: 7, letter: 'H' },
];

const normIssueHeader = (value: string) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const CORE_ISSUE_HEADERS = new Set(ISSUE_FALLBACK_COLUMNS.map((column) => normIssueHeader(column.name)));

const issueColumnClass = (header: string) => {
  const normalized = normIssueHeader(header);
  if (normalized === 'runtimestamp') return 'min-w-[150px]';
  if (normalized === 'date') return 'min-w-[100px]';
  if (normalized === 'tag') return 'min-w-[110px]';
  if (normalized === 'item') return 'min-w-[260px]';
  if (normalized === 'cause' || normalized === 'suggestedfix') return 'min-w-[230px]';
  if (normalized === 'ticketlink') return 'min-w-[90px]';
  if (normalized === 'status') return 'min-w-[110px]';
  return 'min-w-[150px]';
};

const formatIssueDate = (value: string) => {
  const match = value?.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) return value;

  const [, year, month, day] = match;
  const monthName = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][Number(month) - 1];
  return monthName ? `${monthName}-${day.padStart(2, '0')}-${year}` : value;
};

export function CsInsightsDashboard({
  canEdit = false,
  dateParams,
  refreshTrigger,
  onLoadingChange,
  onLastUpdatedChange,
}: Props) {
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [deletingIssueColumnIndex, setDeletingIssueColumnIndex] = useState<number | null>(null);
  const [issueColumnError, setIssueColumnError] = useState("");
  const [savingIssueCell, setSavingIssueCell] = useState<string | null>(null);
  const previousRefreshTriggerRef = useRef(refreshTrigger);
  const issueSheetApi = api.templateSheet.forSheet("customer_service_issues_anomalies");

  const fetchInsights = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getCsInsights({ ...(dateParams || {}), ...(refresh ? { refresh: true } : {}) });
      setData(res);
      setLastUpdated(new Date());
    } catch (err: any) {
      setError(err?.message || 'Failed to load Customer Service insights');
    } finally {
      setLoading(false);
    }
  }, [dateParams]);

  useEffect(() => { void fetchInsights(); }, [fetchInsights]);

  useEffect(() => {
    onLoadingChange?.(loading);
  }, [loading, onLoadingChange]);

  useEffect(() => {
    onLastUpdatedChange?.(lastUpdated);
  }, [lastUpdated, onLastUpdatedChange]);

  useEffect(() => () => {
    onLoadingChange?.(false);
  }, [onLoadingChange]);

  // Global header Refresh button → force a fresh sheet read.
  useEffect(() => {
    if (refreshTrigger === undefined || previousRefreshTriggerRef.current === refreshTrigger) return;
    previousRefreshTriggerRef.current = refreshTrigger;
    void fetchInsights(true);
  }, [fetchInsights, refreshTrigger]);

  const issueColumns = useMemo<IssueColumn[]>(() => {
    if (data?.issues_columns?.length) return data.issues_columns;
    return ISSUE_FALLBACK_COLUMNS;
  }, [data?.issues_columns]);

  const addIssueColumn = async (name: string) => {
    setIssueColumnError("");
    await issueSheetApi.addColumn({ name });
    await fetchInsights(true);
  };

  const deleteIssueColumn = async (column: IssueColumn) => {
    if (!canEdit || deletingIssueColumnIndex !== null) return;

    const label = column.name || column.letter || `Column ${column.col_index + 1}`;
    const confirmed = window.confirm(`Delete column "${label}" from Issues & Anomalies?`);
    if (!confirmed) return;

    setDeletingIssueColumnIndex(column.col_index);
    setIssueColumnError("");
    try {
      await issueSheetApi.deleteColumn(column.col_index);
      await fetchInsights(true);
    } catch (err: any) {
      setIssueColumnError(err?.message || "Failed to delete column.");
    } finally {
      setDeletingIssueColumnIndex(null);
    }
  };

  const saveIssueCell = async (sheetRow: number, colIndex: number, value: string) => {
    const key = `${sheetRow}:${colIndex}`;
    if (!canEdit || savingIssueCell === key) return;
    setSavingIssueCell(key);
    setIssueColumnError("");
    try {
      await issueSheetApi.updateCell({ sheet_row: sheetRow, col_index: colIndex, value });
      await fetchInsights(true);
    } catch (err: any) {
      setIssueColumnError(err?.message || "Failed to save cell.");
    } finally {
      setSavingIssueCell(null);
    }
  };

  const renderIssueCell = (issue: IssueRow, column: IssueColumn) => {
    const header = column.name || column.letter || `Column ${column.col_index + 1}`;
    const normalized = normIssueHeader(header);
    const rawValue = issue.values?.[issueColumns.findIndex((col) => col.col_index === column.col_index)]
      ?? issue[`__col_${column.col_index}`]
      ?? issue[header]
      ?? "";
    const value = String(rawValue || "");

    if (normalized === 'date') {
      return <span className="tabular-nums">{formatIssueDate(value)}</span>;
    }
    if (normalized === 'tag') {
      return value ? (
        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-medium border whitespace-nowrap ${tagBadge(value)}`}>
          {value}
        </span>
      ) : null;
    }
    if (normalized === 'ticketlink') {
      return value ? (
        <a
          href={value}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 whitespace-nowrap"
        >
          <ExternalLink className="w-3 h-3 shrink-0" />
          Open
        </a>
      ) : (
        <span className="text-dark-text3 opacity-40">-</span>
      );
    }
    if (normalized === 'status') {
      return value ? (
        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-medium border whitespace-nowrap ${statusBadge(value)}`}>
          {value}
        </span>
      ) : (
        <span className="text-dark-text3 opacity-40">-</span>
      );
    }
    return <div className="break-words leading-relaxed whitespace-pre-line" title={value}>{value}</div>;
  };

  const frame = (children: ReactNode) => (
    <PageLoadingBoundary skeletonKey="customer_service_insights" contentOnly columns={issueColumns.map(column => ({ key: String(column.col_index), label: column.name, kind: "text" as const }))} scope="page" name="Customer Service insights" variant="cards" loading={loading && !data} error={Boolean(error)}>{children}</PageLoadingBoundary>
  );

  if (error && !data) {
    return frame(
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center pt-4">
        <XCircle className="w-12 h-12 text-red-500 mb-4" />
        <h3 className="text-xs font-medium text-dark-text mb-2">Error Loading Dashboard</h3>
        <p className="text-dark-text2 mb-6">{error}</p>
        <button onClick={() => void fetchInsights(true)} disabled={loading} className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors">
          Try Again
        </button>
      </div>
    );
  }
  if (!data || (data.common_issues.length === 0 && data.repeat_questions.length === 0 && data.issues.length === 0)) {
    return frame(
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center pt-4">
        <ClipboardList className="w-12 h-12 text-dark-text3 mb-4" />
        <h3 className="text-xs font-medium text-dark-text mb-2">No insights yet</h3>
        <p className="text-dark-text2">The Freshdesk Manager Log sheet has no analysis runs to show. Run the Freshdesk manager to populate it.</p>
        {error && <div role="alert" className="mt-3 text-xs text-dark-text2"><p>{error}</p><button type="button" disabled={loading} onClick={() => void fetchInsights(true)} className="btn-secondary mt-2">Retry</button></div>}
      </div>
    );
  }

  return frame(
    <div className="flex-1 flex flex-col min-h-0 pt-4 overflow-auto custom-scrollbar">
      {error && <div role="alert" className="mb-3 flex items-center justify-between gap-3 text-xs text-dark-text2"><span>{error}</span><button type="button" disabled={loading} onClick={() => void fetchInsights(true)} className="btn-secondary text-xs">Retry</button></div>}
      {/* ═══ KPI Row 1 — Common Issues Summary ═══ */}
      <div className="shrink-0 mb-5">
        <div className="flex items-center gap-2 mb-3">
          <BarChart3 size={13} className="text-indigo-400" />
          <h2 className="text-xs font-bold text-dark-text2 uppercase tracking-wider">Common Issues Summary</h2>
          {data.common_issues_run && (
            <span className="text-[10px] text-dark-text3">Latest run · {data.common_issues_run}</span>
          )}
        </div>
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))' }}>
          <div className="card border-t-[3px] border-slate-500">
            <div className="text-[10px] text-dark-text3 font-medium mb-1 uppercase tracking-wider">Total Tickets</div>
            <div className="text-xs font-bold">{data.common_issues_total}</div>
          </div>
          {data.common_issues.map((c, i) => (
            <div key={c.category} className={`card border-t-[3px] ${KPI_ACCENTS[i % KPI_ACCENTS.length]}`}>
              <div className="text-[10px] text-dark-text3 font-medium mb-1 uppercase tracking-wider truncate" title={c.category}>{c.category}</div>
              <div className="text-xs font-bold">{c.count}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ═══ KPI Row 2 — Repeat Questions ═══ */}
      <div className="shrink-0 mb-5">
        <div className="flex items-center gap-2 mb-3">
          <MessageCircleQuestion size={13} className="text-indigo-400" />
          <h2 className="text-xs font-bold text-dark-text2 uppercase tracking-wider">Repeat Questions</h2>
          {data.repeat_questions_run && (
            <span className="text-[10px] text-dark-text3">Latest run · {data.repeat_questions_run}</span>
          )}
        </div>
        {data.repeat_questions.length === 0 ? (
          <div className="card text-[11px] text-dark-text3">No repeat questions in the latest run.</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {data.repeat_questions.map(q => (
              <div key={`${q.rank}-${q.question}`} className="card border-t-[3px] border-indigo-500 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="shrink-0 w-6 h-6 rounded-full bg-indigo-500/20 flex items-center justify-center text-indigo-300 text-[10px] font-bold">
                      #{q.rank || '—'}
                    </span>
                    {q.category && (
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border whitespace-nowrap ${repeatQuestionTagBadge(q.category)}`}>
                        {q.category}
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-bold leading-none shrink-0" title={`Asked ${q.count} times`}>{q.count}</div>
                </div>
                <p className="text-xs font-medium text-dark-text leading-relaxed line-clamp-2" title={q.question}>{q.question}</p>
                {q.answer && (
                  <p className="text-[11px] text-dark-text3 leading-relaxed line-clamp-2" title={q.answer}>{q.answer}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ═══ Table — Issues & Anomalies ═══ */}
      {/* shrink-0 so this section keeps its natural height and the WHOLE view
          scrolls (no cramped inner scrollbar showing one row at a time) */}
      <div className="flex flex-col shrink-0 pb-2">
        <div className="flex items-center gap-2 mb-3 shrink-0">
          <AlertTriangle size={13} className="text-indigo-400" />
          <h2 className="text-xs font-bold text-dark-text2 uppercase tracking-wider">Issues &amp; Anomalies</h2>
          {data.issues_run && (
            <span className="text-[10px] text-dark-text3">Latest run · {data.issues_run}</span>
          )}
        </div>
        <div className="card p-0 overflow-hidden flex flex-col bg-dark-bg2 border border-dark-border rounded-xl shadow-lg shadow-black/20">
          {issueColumnError && (
            <div className="border-b border-red-500/20 bg-red-500/[0.04] px-4 py-2 text-xs text-red-300">
              {issueColumnError}
            </div>
          )}
          <div className="overflow-x-auto custom-scrollbar relative">
            <ColorableTable id="CsInsightsDashboard-1"><table className="text-xs text-left border-collapse w-full">
              <thead className="text-[10px] text-dark-text3 uppercase tracking-wide bg-dark-bg2 sticky top-0 z-40 border-b-2 border-dark-border2">
                <tr>
                  {issueColumns.map((column, index) => {
                    const header = column.name || column.letter || `Column ${index + 1}`;
                    const isDeleting = deletingIssueColumnIndex === column.col_index;
                    return (
                      <DeletableColumnHeader
                        key={`${column.col_index}-${header}`}
                        column={column}
                        label={header}
                        canDelete={canEdit}
                        isDeleting={isDeleting}
                        deleteDisabled={deletingIssueColumnIndex !== null}
                        onDelete={deleteIssueColumn}
                        className={`group px-4 py-3 font-semibold text-left border-r border-dark-border/60 ${issueColumnClass(header)}`}
                      />
                    );
                  })}
                  <AddColumnHeader
                    canEdit={canEdit}
                    onAdd={addIssueColumn}
                    onError={setIssueColumnError}
                    onStart={() => setIssueColumnError("")}
                    thClassName="px-4 py-3 text-right"
                  />
                </tr>
              </thead>
              <tbody>
                {data.issues.length === 0 ? (
                  <tr>
                    <td colSpan={issueColumns.length + 1} className="px-4 py-8 text-center text-dark-text3">No issues or anomalies detected.</td>
                  </tr>
                ) : data.issues.map((issue, i) => (
                  <tr key={`${issue.run_timestamp}-${issue.tag}-${i}`} className="group hover:bg-dark-bg3/50 border-b border-dark-border/50 transition-colors h-10">
                    {issueColumns.map((column) => {
                      const sheetRow = Number(issue.sheet_row);
                      const colIndex = Number(column.col_index);
                      const value = String(
                        issue.values?.[issueColumns.findIndex((col) => col.col_index === column.col_index)]
                        ?? issue[`__col_${column.col_index}`]
                        ?? issue[column.name]
                        ?? ""
                      );
                      const normalizedHeader = normIssueHeader(column.name || "");
                      const isCustomColumn = Boolean(normalizedHeader) && !CORE_ISSUE_HEADERS.has(normalizedHeader);
                      const editKey = `${sheetRow}:${colIndex}`;
                      const isSaving = savingIssueCell === editKey;
                      return (
                        <td
                          key={`${issue.run_timestamp}-${i}-${column.col_index}`}
                          className="px-2 py-2 align-top text-dark-text2 border-r border-dark-border/50"
                        >
                          {isCustomColumn ? (
                            <div className="relative">
                              <input
                                key={`${editKey}:${value}`}
                                defaultValue={value}
                                disabled={!canEdit || !Number.isFinite(sheetRow) || !Number.isFinite(colIndex) || isSaving}
                                onBlur={(event) => {
                                  const next = event.currentTarget.value;
                                  if (next !== value) saveIssueCell(sheetRow, colIndex, next);
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    event.currentTarget.blur();
                                  }
                                  if (event.key === "Escape") {
                                    event.preventDefault();
                                    event.currentTarget.value = value;
                                    event.currentTarget.blur();
                                  }
                                }}
                                className="min-h-8 w-44 rounded-md border border-transparent bg-transparent px-2 py-1 text-[11px] text-dark-text2 outline-none transition-colors placeholder:text-dark-text3/50 hover:border-dark-border/70 hover:bg-dark-bg3 focus:border-indigo-400 focus:bg-dark-bg3 disabled:cursor-default disabled:opacity-100"
                                placeholder="-"
                                title={value}
                              />
                              {isSaving && <RefreshCcw size={11} className="absolute right-2 top-2 text-dark-accent" />}
                            </div>
                          ) : renderIssueCell(issue, column)}
                        </td>
                      );
                    })}
                    <td className="w-12 px-2 py-2" />
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t border-dark-border bg-dark-bg2 shrink-0 text-[11px] text-dark-text3">
            <span>
              <span className="font-medium text-dark-text">{data.issues.length}</span> {data.issues.length === 1 ? 'issue' : 'issues'} detected
            </span>
            <span>Live from the Freshdesk Manager Log sheet · all rows synced</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default CsInsightsDashboard;
