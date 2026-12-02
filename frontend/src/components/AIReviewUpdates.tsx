import { SkBlock } from "./ui/SkeletonPrimitives";
import PageSkeleton from "./ui/PageSkeleton";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
/**
 * AI Review Updates — rich expanded cards.
 *
 * Each card shows the full rubric breakdown (4 categories × 25 pts as colored
 * bars), Strengths / Areas to Improve, summary, and a Re-run button.
 *
 * Rubric labels are picked from RUBRIC_BY_TYPE based on content_data.type:
 *   Blogs / Guest Blog            → Writing / SEO / Brand / Engagement
 *   Product                       → Accuracy / Description / Media / Categorization
 *   Meta Description / Pinterest  → Length / Keyword / CTA / Uniqueness
 *   Collection / FAQs             → Coverage / Structure / Linking / SEO
 *
 * Filter is sourced from the page header date picker (dateFilter prop) — single
 * source of truth, no duplicate controls.
 */
import { useEffect, useState, useCallback } from "react";
import {
  Bot, RefreshCw, ExternalLink, AlertCircle, ChevronDown, ChevronUp,
  ArrowRight, CheckCircle2,
} from "lucide-react";

import { api } from "../lib/api";
import type { ReviewListItem, ReviewStatus, ReviewListResponse, TeamOption } from "../types";

interface Props {
  /** Optional YYYY-MM-DD — filter to reviews of content_data rows from that day. */
  dateFilter?: string;
  dateFrom?: string;
  dateTo?: string;
  /** Bump to force a reload (e.g. after triggering a new review elsewhere). */
  refreshKey?: number;
}

// ── Per-rubric category mapping ────────────────────────────────────
// Mirrors backend/services/ai_review.TYPE_TO_DEPT + the 4 department prompts in
// services/prompt.py. Keep in sync — changing prompts means changing these keys.
//
//   content        prompt → writing_quality / seo / brand_alignment / engagement
//   product-listing prompt → accuracy / description / media / categorization
//   marketing      prompt → creative / audience / channel / brand
//   seo            prompt → keyword / onpage / technical / content_intent
const _CONTENT_RUBRIC: [string, string][] = [
  ["writing_quality_score", "Writing"],
  ["seo_score",             "SEO"],
  ["brand_alignment_score", "Brand"],
  ["engagement_score",      "Engagement"],
];
const _LISTING_RUBRIC: [string, string][] = [
  ["accuracy_score",        "Accuracy"],
  ["description_score",     "Description"],
  ["media_score",           "Media"],
  ["categorization_score",  "Categorization"],
];
const _MARKETING_RUBRIC: [string, string][] = [
  ["creative_score",        "Creative"],
  ["audience_score",        "Audience Fit"],
  ["channel_score",         "Channel"],
  ["brand_score",           "Brand"],
];
const _SEO_RUBRIC: [string, string][] = [
  ["keyword_score",         "Keyword Strategy"],
  ["onpage_score",          "On-Page"],
  ["technical_score",       "Technical"],
  ["content_intent_score",  "Search Intent"],
];

const RUBRIC_BY_TYPE: Record<string, [string, string][]> = {
  "Blogs":            _CONTENT_RUBRIC,
  "Guest Blog":       _CONTENT_RUBRIC,
  "FAQs":             _CONTENT_RUBRIC,
  "Product":          _LISTING_RUBRIC,
  "Meta Description": _SEO_RUBRIC,
  "Collection":       _SEO_RUBRIC,
  "Pinterst poster description":  _MARKETING_RUBRIC,
  "Pinterest poster description": _MARKETING_RUBRIC,
};

const DEFAULT_RUBRIC = _CONTENT_RUBRIC;

const REC_COLOR: Record<string, string> = {
  approve: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  revise:  "bg-amber-500/15   text-amber-400   border-amber-500/30",
  reject:  "bg-red-500/15     text-red-400     border-red-500/30",
};

/** Colour a single rubric bar by its 0-25 value. */
function barCls(value: number): string {
  if (value >= 20) return "bg-emerald-500";  // 80%+
  if (value >= 13) return "bg-amber-500";    // 52%+
  return "bg-red-500";
}

export default function AIReviewUpdates({ dateFilter = "", dateFrom = "", dateTo = "", refreshKey = 0 }: Props) {
  const [items, setItems] = useState<ReviewListItem[]>([]);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [teamCounts, setTeamCounts] = useState<Record<string, number>>({});
  /** Active team filter — "" means all teams. */
  const [teamFilter, setTeamFilter] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Content IDs currently being re-reviewed (button spinner). */
  const [pendingIds, setPendingIds] = useState<Set<number>>(new Set());
  const rangeLabel = dateFrom && dateTo
    ? dateFrom === dateTo ? dateFrom : `${dateFrom} → ${dateTo}`
    : dateFilter;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // 1) Always fetch the UNFILTERED set first so the chip counts reflect the
      //    full universe for this date (not the filtered subset).
      const baseParams: any = { limit: 200 };
      if (dateFrom || dateTo) { baseParams.date_from = dateFrom; baseParams.date_to = dateTo; }
      else if (dateFilter) { baseParams.date_from = dateFilter; baseParams.date_to = dateFilter; }
      const base = await api.listContentReviews(baseParams) as ReviewListResponse;
      setTeams(base.teams || []);
      setTeamCounts(base.team_counts || {});

      // 2) If a team filter is set, refetch scoped to that team for the list view.
      if (teamFilter) {
        const filtered = await api.listContentReviews({ ...baseParams, team: teamFilter }) as ReviewListResponse;
        setItems(filtered.items || []);
      } else {
        setItems(base.items || []);
      }
    } catch (e: any) {
      setError(e?.message || "Failed to load reviews");
    } finally {
      setLoading(false);
    }
  }, [dateFilter, dateFrom, dateTo, teamFilter]);

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [dateFilter, dateFrom, dateTo, teamFilter, refreshKey]);

  const handleRerun = useCallback(async (contentId: number) => {
    setPendingIds(prev => new Set(prev).add(contentId));
    try {
      await api.triggerContentReview(contentId);

      const MAX_POLLS = 15;
      for (let i = 0; i < MAX_POLLS; i++) {
        await new Promise(r => setTimeout(r, 2000));
        try {
          const r = await api.getContentReview(contentId) as { review: { status: ReviewStatus } | null };
          const status = r.review?.status;
          if (status === "completed" || status === "failed") break;
        } catch { /* keep polling */ }
      }
      await load();
    } catch (e: any) {
      alert(e?.message || "Failed to trigger review");
    } finally {
      setPendingIds(prev => {
        const next = new Set(prev);
        next.delete(contentId);
        return next;
      });
    }
  }, [load]);

  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4">
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <div className="w-5 h-5 rounded bg-cyan-500/15 text-cyan-400 flex items-center justify-center">
          <Bot size={11} />
        </div>
        <h2 className="text-xs font-semibold text-cyan-400 uppercase tracking-wider">AI Review Updates</h2>
        {items.length > 0 && (
          <span className="text-[10px] bg-cyan-500/15 text-cyan-400 border border-cyan-500/30 rounded-full px-2 py-0.5">
            {items.length} review{items.length !== 1 ? "s" : ""}
          </span>
        )}
        {rangeLabel && (
          <span className="text-[10px] text-dark-text3">
            · for <span className="text-dark-text2 font-medium">{rangeLabel}</span>
          </span>
        )}
        <button aria-busy={loading} disabled={loading}
          onClick={load}
          className="ml-auto text-[10px] text-dark-text3 hover:text-dark-text2 flex items-center gap-1"
          title="Reload"
        >
          <RefreshCw size={10} /> {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {/* Department filter chips — counts reflect the unfiltered set so the user sees
          how many reviews each team has even when narrowed to a single team. */}
      {teams.length > 0 && (
        <div className="flex items-center gap-1.5 mb-3 flex-wrap">
          <span className="text-[10px] text-dark-text3 uppercase tracking-wider mr-1">Team:</span>
          <TeamChip
            active={teamFilter === ""}
            onClick={() => setTeamFilter("")}
            count={Object.values(teamCounts).reduce((a, b) => a + b, 0)}
          >
            All
          </TeamChip>
          {teams.map(t => (
            <TeamChip
              key={t.slug}
              active={teamFilter === t.slug}
              onClick={() => setTeamFilter(teamFilter === t.slug ? "" : t.slug)}
              count={teamCounts[t.slug] ?? 0}
            >
              {t.label}
            </TeamChip>
          ))}
        </div>
      )}

      {error ? (
        <div className="flex items-center gap-2 text-xs text-red-400 py-4">
          <AlertCircle size={12} /> {error}
        </div>
      ) : (<PageLoadingBoundary loading={loading && items.length === 0} compact skeleton={<PageSkeleton name="AI reviews"><div className="space-y-3">{[0, 1].map(row => <div key={row} className="space-y-3 rounded-md border border-dark-border p-3"><div className="flex justify-between"><SkBlock width="65%" height={13} /><SkBlock width={50} height={20} /></div><SkBlock width="90%" height={10} /><SkBlock width="72%" height={10} /><SkBlock width={92} height={25} /></div>)}</div></PageSkeleton>}>{loading && items.length === 0 ? null : items.length === 0 ? (
        <div className="py-8 text-center text-dark-text3 text-xs">
          <p>No AI reviews{rangeLabel ? ` for ${rangeLabel}` : " yet"}.</p>
          <p className="mt-1">Click <span className="text-cyan-400 font-medium">Run AI Review</span> on a pipeline card to start one.</p>
        </div>
      ) : (
        // Cap the visible area to roughly two cards — anything more scrolls inside
        // the panel instead of stretching the page. The negative margin offsets
        // the right padding so the scrollbar sits flush with the panel edge.
        <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1 -mr-1">
          {items.map(it => (
            <ReviewCard
              key={it.review_id}
              item={it}
              isPending={pendingIds.has(it.content_id)}
              onRerun={() => handleRerun(it.content_id)}
            />
          ))}
        </div>
      )}</PageLoadingBoundary>)}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
function ReviewCard({
  item, isPending, onRerun,
}: {
  item: ReviewListItem;
  isPending: boolean;
  onRerun: () => void;
}) {
  const [expanded, setExpanded] = useState(true);

  const review = typeof item.review_json === "object" && item.review_json !== null
    ? item.review_json as Record<string, any>
    : null;

  const inFlight = isPending || item.review_status === "pending" || item.review_status === "running";
  const failed   = item.review_status === "failed";
  const done     = item.review_status === "completed";

  const rubric = item.type ? (RUBRIC_BY_TYPE[item.type] || DEFAULT_RUBRIC) : DEFAULT_RUBRIC;
  const score = item.score ?? 0;
  const passedGate = done && score >= 70;
  const scorePillCls = !done
    ? "bg-dark-bg3 text-dark-text3 border-dark-border"
    : passedGate
      ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
      : "bg-red-500/15 text-red-400 border-red-500/30";

  return (
    <div className="bg-dark-bg3 border border-dark-border rounded-lg p-3">
      {/* Header row: arrow + assignee + timestamp + score pill */}
      <div className="flex items-center gap-2 flex-wrap text-xs">
        <ArrowRight size={11} className="text-dark-text3 shrink-0" />
        <span className="font-medium text-dark-text">{item.employee || "—"}</span>
        <span className="text-dark-text3">
          {item.completed_at
            ? new Date(item.completed_at).toLocaleString()
            : item.started_at
              ? `started ${new Date(item.started_at).toLocaleString()}`
              : item.date}
        </span>
        {done && (
          <span className={`text-sm font-bold border rounded-full px-3 py-1 ${scorePillCls}`}>
            {passedGate
              ? <span className="inline-flex items-center gap-1.5"><CheckCircle2 size={14}/> {item.grade} · {score}</span>
              : <span className="inline-flex items-center gap-1.5"><AlertCircle size={14}/> Below 70</span>}
          </span>
        )}
        {inFlight && (
          <span className="text-[10px] font-semibold text-cyan-400 inline-flex items-center gap-1 bg-cyan-500/10 border border-cyan-500/30 rounded-full px-2 py-0.5">
            <RefreshCw size={10}/> Reviewing
          </span>
        )}
        {failed && (
          <span className="text-[10px] font-semibold text-red-400 inline-flex items-center gap-1 bg-red-500/10 border border-red-500/30 rounded-full px-2 py-0.5">
            <AlertCircle size={10}/> Failed
          </span>
        )}
        {item.type && (
          <span className="text-[9px] uppercase tracking-wider text-dark-text3 bg-dark-bg2 border border-dark-border rounded px-1.5 py-0.5">
            {item.type}
          </span>
        )}
        {item.process && (
          <span className="text-[9px] uppercase tracking-wider text-indigo-300 bg-indigo-500/10 border border-indigo-500/30 rounded px-1.5 py-0.5">
            {item.process}
          </span>
        )}
        {item.team_label && (
          <span className="text-[9px] uppercase tracking-wider text-cyan-400 bg-cyan-500/10 border border-cyan-500/30 rounded px-1.5 py-0.5">
            {item.team_label}
          </span>
        )}
        {item.recommendation && (
          <span className={`text-[9px] font-semibold uppercase tracking-wider rounded-full px-2 py-0.5 border ${REC_COLOR[item.recommendation] || ""}`}>
            {item.recommendation}
          </span>
        )}
        <a href={item.live_url} target="_blank" rel="noreferrer"
           className="ml-auto text-[10px] text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1">
          <span className="truncate max-w-[260px]">{prettyUrl(item.live_url)}</span>
          <ExternalLink size={9} className="shrink-0"/>
        </a>
      </div>

      {/* Summary */}
      {review?.summary && (
        <p className="text-xs text-dark-text2 mt-2 leading-relaxed">{review.summary}</p>
      )}
      {failed && item.error && (
        <p className="text-xs text-red-400 mt-2">{item.error}</p>
      )}

      {/* Expand / collapse toggle */}
      {done && review && (
        <>
          <button
            onClick={() => setExpanded(e => !e)}
            className="mt-3 text-[11px] text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1"
          >
            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            {expanded ? "Hide details" : "Show details"}
          </button>

          {expanded && (
            <div className="mt-3 space-y-4">
              {/* Rubric bars — 2-column grid */}
              <div className="grid grid-cols-2 gap-x-6 gap-y-2.5">
                {rubric.map(([key, label]) => {
                  const v = Number(review[key] ?? 0);
                  const pct = Math.min(100, Math.max(0, (v / 25) * 100));
                  return (
                    <div key={key}>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="text-dark-text2 font-medium">{label}</span>
                        <span className="text-dark-text3 tabular-nums">{v}/25</span>
                      </div>
                      <div className="h-1.5 bg-dark-bg2 rounded-full overflow-hidden">
                        <div className={`h-full rounded-full transition-all ${barCls(v)}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Strengths + Areas to Improve — 2-column grid */}
              <div className="grid grid-cols-2 gap-6">
                {Array.isArray(review.strengths) && review.strengths.length > 0 && (
                  <div>
                    <div className="text-[11px] font-semibold text-emerald-400 mb-1.5 inline-flex items-center gap-1">
                      <CheckCircle2 size={11} /> Strengths
                    </div>
                    <ul className="text-[11px] text-dark-text2 space-y-1 leading-snug">
                      {review.strengths.map((s: string, i: number) => (
                        <li key={i} className="flex gap-1.5">
                          <span className="text-dark-text3 shrink-0">•</span>
                          <span>{s}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {Array.isArray(review.improvements) && review.improvements.length > 0 && (
                  <div>
                    <div className="text-[11px] font-semibold text-amber-400 mb-1.5 inline-flex items-center gap-1">
                      <ArrowRight size={11} /> Areas to Improve
                    </div>
                    <ul className="text-[11px] text-dark-text2 space-y-1 leading-snug">
                      {review.improvements.map((s: string, i: number) => (
                        <li key={i} className="flex gap-1.5">
                          <span className="text-dark-text3 shrink-0">•</span>
                          <span>{s}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Actions */}
      <div className="mt-3 flex items-center gap-2">
        <button aria-busy={inFlight}
          onClick={onRerun}
          disabled={inFlight}
          className="text-[11px] flex items-center gap-1.5 px-3 py-1.5 rounded bg-dark-bg2 border border-dark-border text-dark-text2 hover:border-cyan-500/40 hover:text-cyan-300 disabled:opacity-50 disabled:cursor-not-allowed"
          title={done ? "Re-run AI review" : "Run AI review"}
        >
          {inFlight
            ? <><RefreshCw size={11}/> Re-running…</>
            : <><RefreshCw size={11}/> Re-run Review</>}
        </button>
      </div>
    </div>
  );
}

function TeamChip({
  active, onClick, count, children,
}: {
  active: boolean;
  onClick: () => void;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`text-[10px] px-2 py-0.5 rounded-full border transition-colors flex items-center gap-1.5 ${
        active
          ? "bg-cyan-500/20 text-cyan-300 border-cyan-500/40"
          : "bg-dark-bg3 text-dark-text3 border-dark-border hover:border-cyan-500/30 hover:text-dark-text2"
      }`}
    >
      <span>{children}</span>
      <span className={`text-[9px] tabular-nums ${active ? "text-cyan-400" : "text-dark-text3"}`}>{count}</span>
    </button>
  );
}

function prettyUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.replace(/\/$/, "") || u.hostname;
  } catch {
    return url;
  }
}
