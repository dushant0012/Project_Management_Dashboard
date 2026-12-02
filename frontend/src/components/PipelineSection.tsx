import { Clock } from "lucide-react";
/**
 * Pipeline — 3-column board driven by content_data.status.
 *
 *   PENDING (blank/null status)  →  CHANGED  →  POSTED
 *
 * Each card represents a content_data row. Click "Run AI Review" to evaluate
 * the live URL — the card's score badge updates when the background job lands.
 *
 * Filters:
 *   - dateFilter (prop) — sourced from the page header date picker. When set,
 *     only rows with `date == dateFilter` show.
 *   - type chips        — local UI state.
 *
 * Reviews are loaded in bulk for the visible rows so each card knows its score
 * without N+1 round-trips.
 */
import { useEffect, useMemo, useState, useCallback } from "react";
import { Bot, RefreshCw, ExternalLink, AlertCircle, Sparkles } from "lucide-react";

import { api } from "../lib/api";
import type {
  ContentDataRow, ReviewListItem, ReviewStatus,
} from "../types";

interface Props {
  /** YYYY-MM-DD. When set, only rows whose `date` matches are shown. */
  dateFilter?: string;
  /** Notifies parent (e.g. AIReviewUpdates) to reload when a review completes. */
  onReviewCompleted?: () => void;
}

const COLUMNS = [
  { key: "pending",  label: "Pending",  match: (s: string | null) => !s || s.trim() === "",          accent: "border-t-slate-500"  },
  { key: "changed",  label: "Changed",  match: (s: string | null) => (s || "").toLowerCase() === "changed", accent: "border-t-amber-500"  },
  { key: "posted",   label: "Posted",   match: (s: string | null) => (s || "").toLowerCase() === "posted",  accent: "border-t-emerald-500" },
] as const;

// Mirror of backend TYPE_TO_DEPT (services/ai_review.py) — keep in sync.
const TYPE_TO_TEAM: Record<string, string> = {
  "Blogs":                          "blog",
  "Guest Blog":                     "blog",
  "FAQs":                           "blog",
  "Product":                        "product-listing",
  "Meta Description":               "Meta-Description",
  "Collection":                     "Meta-Description",
  "Pinterst poster description":    "marketing",
  "Pinterest poster description":   "marketing",
};

// Team filter chips — labels match backend TEAM_LABEL in services/ai_review.py
// and the AI Review Updates section so both sections read the same.
const TEAMS: { slug: string; label: string }[] = [
  { slug: "blog",            label: "Blog" },
  { slug: "product-listing", label: "Product Listing" },
  { slug: "marketing",       label: "Marketing" },
  { slug: "Meta-Description",label: "SEO" },
];

function typeToTeam(type: string | null | undefined): string {
  return TYPE_TO_TEAM[(type || "").trim()] || "content";
}

const GRADE_COLOR: Record<string, string> = {
  A: "text-emerald-400",
  B: "text-lime-400",
  C: "text-amber-400",
  D: "text-orange-400",
  F: "text-red-400",
};

const REC_COLOR: Record<string, string> = {
  approve: "bg-emerald-500/15 text-emerald-400",
  revise:  "bg-amber-500/15   text-amber-400",
  reject:  "bg-red-500/15     text-red-400",
};

export default function PipelineSection({ dateFilter = "", onReviewCompleted }: Props) {
  const [rows, setRows] = useState<ContentDataRow[]>([]);
  const [reviewsByContent, setReviewsByContent] = useState<Record<number, ReviewListItem>>({});
  // "" = All teams; otherwise a slug from TYPE_TO_TEAM (content / product-listing / marketing / seo).
  const [teamFilter, setTeamFilter] = useState<string>("");
  const [employeeFilter, setEmployeeFilter] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** content_data IDs that are currently being reviewed (button spinner + disabled). */
  const [pendingIds, setPendingIds] = useState<Set<number>>(new Set());

  const loadRows = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params: any = { per_page: 500 };
      if (dateFilter) { params.date_from = dateFilter; params.date_to = dateFilter; }
      const r = await api.listContentData(params) as { data: ContentDataRow[]; total: number };
      setRows(r.data || []);
    } catch (e: any) {
      setError(e?.message || "Failed to load content");
    } finally {
      setLoading(false);
    }
  }, [dateFilter]);

  const loadReviews = useCallback(async () => {
    try {
      // Server returns up to 500 most recent reviews; for the day-filtered case
      // we narrow to that date so the join is small.
      const params: any = { limit: 500 };
      if (dateFilter) { params.date_from = dateFilter; params.date_to = dateFilter; }
      const r = await api.listContentReviews(params) as { items: ReviewListItem[] };
      const byId: Record<number, ReviewListItem> = {};
      for (const it of r.items || []) byId[it.content_id] = it;
      setReviewsByContent(byId);
    } catch (e) {
      console.error("[PipelineSection] reviews load failed", e);
    }
  }, [dateFilter]);

  useEffect(() => { loadRows(); loadReviews(); /* eslint-disable-next-line */ }, [dateFilter]);

  // Derived: per-team row counts + distinct employees for filter chips
  const { teamCounts, employeeOptions } = useMemo(() => {
    const teams = new Map<string, number>();
    const emps  = new Map<string, number>();
    for (const r of rows) {
      const slug = typeToTeam(r.type);
      teams.set(slug, (teams.get(slug) || 0) + 1);
      if (r.employee) emps.set(r.employee, (emps.get(r.employee) || 0) + 1);
    }
    return {
      teamCounts:      teams,
      employeeOptions: [...emps.entries()].sort((a, b) => b[1] - a[1]),
    };
  }, [rows]);

  // Apply team + employee filters client-side
  const filteredRows = useMemo(() => {
    return rows.filter(r =>
      (!teamFilter || typeToTeam(r.type) === teamFilter) &&
      (!employeeFilter || r.employee === employeeFilter)
    );
  }, [rows, teamFilter, employeeFilter]);

  // Group into status columns
  const grouped = useMemo(() => {
    const out: Record<string, ContentDataRow[]> = { pending: [], changed: [], posted: [] };
    for (const r of filteredRows) {
      for (const col of COLUMNS) {
        if (col.match(r.status)) { out[col.key].push(r); break; }
      }
    }
    return out;
  }, [filteredRows]);

  /** Trigger AI review for a row; poll every 2s for up to ~30s; refresh on done. */
  const runReview = useCallback(async (row: ContentDataRow) => {
    setPendingIds(prev => new Set(prev).add(row.id));
    try {
      await api.triggerContentReview(row.id);

      const MAX_POLLS = 15;
      for (let i = 0; i < MAX_POLLS; i++) {
        await new Promise(r => setTimeout(r, 2000));
        try {
          const r = await api.getContentReview(row.id) as { review: { status: ReviewStatus } | null };
          const status = r.review?.status;
          if (status === "completed" || status === "failed") break;
        } catch {
          // network blip — keep polling
        }
      }
      await loadReviews();
      onReviewCompleted?.();
      try {
        // Notify page to open the blog drawer for this content id so the user
        // can see the full review details (mirrors pipeline UI behavior).
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("open-blog-drawer", { detail: { id: row.id, url: row.live_url } }));
        }
      } catch (e) {
        // ignore
      }
    } catch (e: any) {
      alert(e?.message || "Failed to trigger review");
    } finally {
      setPendingIds(prev => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
    }
  }, [loadReviews, onReviewCompleted]);

  // ── KPI strip ───────────────────────────────────────────────
  const kpi = {
    total:   filteredRows.length,
    pending: grouped.pending.length,
    changed: grouped.changed.length,
    posted:  grouped.posted.length,
    postedPct: filteredRows.length ? Math.round((grouped.posted.length / filteredRows.length) * 100) : 0,
  };

  return (
    <div className="space-y-4">
      {/* KPI strip */}
      <div className="grid grid-cols-5 gap-3">
        {[
          { label: "Total",        value: kpi.total,     color: "text-dark-text"       },
          { label: "Pending",      value: kpi.pending,   color: "text-slate-400"       },
          { label: "Changed",      value: kpi.changed,   color: "text-amber-400"       },
          { label: "Posted",       value: kpi.posted,    color: "text-emerald-400"     },
          { label: "% Posted",     value: `${kpi.postedPct}%`, color: "text-indigo-400" },
        ].map(k => (
          <div key={k.label} className="bg-dark-bg2 border border-dark-border rounded-xl px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-dark-text3">{k.label}</div>
            <div className={`text-lg font-bold ${k.color}`}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="bg-dark-bg2 border border-dark-border rounded-xl p-3 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[10px] uppercase tracking-wider text-dark-text3">Team:</span>
          <Chip active={teamFilter === ""} onClick={() => setTeamFilter("")}>All ({rows.length})</Chip>
          {TEAMS.map(t => (
            <Chip key={t.slug} active={teamFilter === t.slug} onClick={() => setTeamFilter(t.slug)}>
              {t.label} ({teamCounts.get(t.slug) || 0})
            </Chip>
          ))}
        </div>
        {employeeOptions.length > 1 && (
          <div className="flex items-center gap-2 ml-auto">
            <span className="text-[10px] uppercase tracking-wider text-dark-text3">Employee:</span>
            <select
              value={employeeFilter}
              onChange={e => setEmployeeFilter(e.target.value)}
              className="bg-dark-bg3 border border-dark-border text-dark-text text-xs rounded-lg px-2 py-1"
            >
              <option value="">All</option>
              {employeeOptions.map(([e, n]) => <option key={e} value={e}>{e} ({n})</option>)}
            </select>
          </div>
        )}
        <button
          onClick={() => { loadRows(); loadReviews(); }}
          className="ml-auto text-[10px] text-dark-text3 hover:text-dark-text2 flex items-center gap-1"
          title="Reload"
         aria-busy={loading} disabled={loading}>
          <RefreshCw size={10} />  {loading ? "Refreshing…" : "Refresh"} </button>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2 flex items-center gap-2 text-xs text-red-300">
          <AlertCircle size={14} /> {error}
        </div>
      )}

      {/* 3-column board */}
      <div className="grid grid-cols-3 gap-3">
        {COLUMNS.map(col => {
          const list = grouped[col.key];
          return (
            <div key={col.key} className={`bg-dark-bg2 border border-dark-border rounded-xl border-t-2 ${col.accent} p-3`}>
              <div className="flex items-center justify-between mb-3 px-1">
                <h3 className="text-xs font-semibold text-dark-text2">{col.label}</h3>
                <span className="text-[10px] bg-dark-bg3 text-dark-text3 rounded-full px-2 py-0.5">{list.length}</span>
              </div>
              <div className="space-y-2 max-h-[600px] overflow-y-auto pr-1 -mr-1">
                {list.length === 0 ? (
                  <div className="text-[10px] text-dark-text3 text-center py-6 italic">No items</div>
                ) : (
                  list.map(row => (
                    <PipelineCard
                      key={row.id}
                      row={row}
                      review={reviewsByContent[row.id] || null}
                      isPending={pendingIds.has(row.id)}
                      onRunReview={() => runReview(row)}
                      canReview={col.key !== "pending"}
                    />
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`text-[10px] px-2 py-0.5 rounded-full border transition-colors ${
        active
          ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/40"
          : "bg-dark-bg3 text-dark-text3 border-dark-border hover:border-indigo-500/30"
      }`}
    >
      {children}
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────
function PipelineCard({
  row, review, isPending, onRunReview, canReview,
}: {
  row: ContentDataRow;
  review: ReviewListItem | null;
  isPending: boolean;
  onRunReview: () => void;
  canReview: boolean;
}) {
  const reviewInFlight = canReview && (review?.review_status === "running" || review?.review_status === "pending" || isPending);
  const reviewFailed   = canReview && review?.review_status === "failed";
  const reviewDone     = canReview && review?.review_status === "completed";
  const reviewJson = review && typeof review.review_json === "object" && review.review_json !== null
    ? review.review_json as any
    : null;

  return (
    <div className="bg-dark-bg3 border border-dark-border rounded-lg p-2.5 hover:border-dark-text3/50 transition-colors">
      <div className="flex items-start gap-2">
        {/* Type tag */}
        <span className="text-[9px] uppercase tracking-wider text-dark-text3 bg-dark-bg2 border border-dark-border rounded px-1.5 py-0.5 shrink-0">
          {row.type || "—"}
        </span>

        {/* Process tag — what work was done (Wriiten / Internal Linking / Tagging). */}
        {row.process && (
          <span className="text-[9px] uppercase tracking-wider text-indigo-300 bg-indigo-500/10 border border-indigo-500/30 rounded px-1.5 py-0.5 shrink-0">
            {row.process}
          </span>
        )}

        {/* Score badge if reviewed */}
        {reviewDone && review?.grade && (
          <span
            className={`text-[10px] font-bold border border-current rounded px-1.5 py-0.5 shrink-0 ${
              GRADE_COLOR[review.grade] || "text-slate-400"
            }`}
            title={`Score ${review.score}/100`}
          >
            {review.grade} · {review.score}
          </span>
        )}
        {reviewInFlight && (
          <span className="text-[10px] text-cyan-400 flex items-center gap-1 shrink-0">
            <Clock size={10}/> reviewing
          </span>
        )}
        {reviewFailed && (
          <span className="text-[10px] text-red-400 flex items-center gap-1 shrink-0" title={review?.error || ""}>
            <AlertCircle size={10}/> failed
          </span>
        )}
      </div>

      <a href={row.live_url} target="_blank" rel="noreferrer"
         className="text-[11px] text-indigo-400 hover:text-indigo-300 mt-1.5 flex items-center gap-1">
        <span className="truncate">{prettyUrl(row.live_url)}</span>
        <ExternalLink size={9} className="shrink-0"/>
      </a>

      <div className="text-[10px] text-dark-text3 mt-1">
        {row.employee || "—"} · {row.date}
      </div>

      {reviewDone && review?.recommendation && (
        <div className="flex items-center gap-2 mt-1.5">
          <span className={`text-[9px] font-semibold uppercase tracking-wider rounded-full px-2 py-0.5 ${REC_COLOR[review.recommendation] || ""}`}>
            {review.recommendation}
          </span>
          {reviewJson?.summary && (
            <span className="text-[10px] text-dark-text3 line-clamp-1">{reviewJson.summary}</span>
          )}
        </div>
      )}

      {canReview && (
        <div className="mt-2 flex items-center gap-2">
          <button
            onClick={onRunReview}
            disabled={reviewInFlight}
            className="text-[10px] flex items-center gap-1 px-2 py-1 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/30 hover:bg-cyan-500/20 disabled:opacity-50 disabled:cursor-not-allowed"
            title={reviewDone ? "Re-run AI review" : "Run AI review"}
           aria-busy={reviewInFlight}>
            {reviewInFlight
              ? <><Sparkles size={10}/> Reviewing…</>
              : reviewDone
                ? <><Sparkles size={10}/> Re-run</>
                : <><Bot size={10}/> Run AI Review</>}
          </button>
          <button
            onClick={() => {
              try {
                if (typeof window !== "undefined") {
                  window.dispatchEvent(new CustomEvent("open-blog-drawer", { detail: { id: row.id, url: row.live_url } }));
                }
              } catch (e) { /* ignore */ }
            }}
            className="text-[10px] px-2 py-1 rounded bg-dark-bg2 border border-dark-border text-dark-text3 hover:text-dark-text2"
            title="View AI review details"
          >
            View
          </button>
        </div>
      )}
    </div>
  );
}

function prettyUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/$/, "");
    return path.split("/").pop() || path || u.hostname;
  } catch {
    return url;
  }
}
