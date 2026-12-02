import { PopupHeader } from "./ui/PopupHeader";
import { SkBlock, SkChart } from "./ui/SkeletonPrimitives";
import PageSkeleton from "./ui/PageSkeleton";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import { PageOverlay } from "./ui/PageOverlay";
import { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  BarChart2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  ExternalLink,
  RefreshCw,
  X,
} from "lucide-react";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } from "recharts";

import { api } from "../lib/api";
import type { ReviewListItem, ReviewListResponse } from "../types";
import ContentWorkOrderModal from "./workorders/ContentWorkOrderModal";

const CONTENT_RUBRIC: [string, string][] = [
  ["writing_quality_score", "Writing"],
  ["seo_score", "SEO"],
  ["brand_alignment_score", "Brand"],
  ["engagement_score", "Engagement"],
];
const LISTING_RUBRIC: [string, string][] = [
  ["accuracy_score", "Accuracy"],
  ["description_score", "Description"],
  ["media_score", "Media"],
  ["categorization_score", "Categorization"],
];
const MARKETING_RUBRIC: [string, string][] = [
  ["creative_score", "Creative"],
  ["audience_score", "Audience Fit"],
  ["channel_score", "Channel"],
  ["brand_score", "Brand"],
];
const SEO_RUBRIC: [string, string][] = [
  ["keyword_score", "Keyword Strategy"],
  ["onpage_score", "On-Page"],
  ["technical_score", "Technical"],
  ["content_intent_score", "Search Intent"],
];

const RUBRIC_BY_TYPE: Record<string, [string, string][]> = {
  "Blogs": CONTENT_RUBRIC,
  "Guest Blog": CONTENT_RUBRIC,
  "FAQs": CONTENT_RUBRIC,
  "Product": LISTING_RUBRIC,
  "Meta Description": SEO_RUBRIC,
  "Collection": SEO_RUBRIC,
  "Pinterst poster description": MARKETING_RUBRIC,
  "Pinterest poster description": MARKETING_RUBRIC,
};

const REC_COLOR: Record<string, string> = {
  approve: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  revise: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  reject: "bg-red-500/15 text-red-400 border-red-500/30",
};

function barCls(value: number): string {
  if (value >= 20) return "bg-emerald-500";
  if (value >= 13) return "bg-amber-500";
  return "bg-red-500";
}

function normalizeUrl(value?: string | null): string {
  if (!value) return "";
  try {
    const u = new URL(value);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}`.toLowerCase();
  } catch {
    return value.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "").toLowerCase();
  }
}

function prettyUrl(value?: string | null): string {
  if (!value) return "";
  try {
    const u = new URL(value);
    return u.pathname.replace(/\/$/, "") || u.hostname;
  } catch {
    return value;
  }
}

function hasReview(data: any | ReviewListItem | null): boolean {
  if (!data) return false;
  return Boolean("review_status" in data ? data.review_id : data.review);
}

async function pollReview(contentId: number) {
  const MAX_POLLS = 15;
  for (let i = 0; i < MAX_POLLS; i++) {
    await new Promise(r => setTimeout(r, 2000));
    try {
      const r = await api.getContentReview(contentId) as any;
      const status = r?.review?.status;
      if (status === "completed" || status === "failed") break;
    } catch {
      // Keep polling; the review worker may still be writing the row.
    }
  }
}

export default function BlogDrawer({
  contentId,
  url,
  onClose,
}: {
  contentId: number;
  url?: string;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [reviewData, setReviewData] = useState<any | ReviewListItem | null>(null);
  const [pvData, setPvData] = useState<any[]>([]);
  const [showAssignModal, setShowAssignModal] = useState(false);

  const loadReview = async () => {
    const response = await api.getContentReview(contentId) as any;
    if (response?.review) return response;

    if (url) {
      const list = await api.listContentReviews({ limit: 500 }).catch(() => null) as ReviewListResponse | null;
      const match = list?.items?.find(item => normalizeUrl(item.live_url) === normalizeUrl(url));
      if (match) return match;
    }

    return response || null;
  };

  const refreshReview = () => {
    setLoading(true);
    loadReview()
      .then(setReviewData)
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    Promise.all([
      loadReview().catch(() => null),
      url ? api.getPageviews(30, url).catch(() => []) : Promise.resolve([]),
    ])
      .then(([review, pv]) => {
        if (!mounted) return;
        const pvResponse = pv as any;
        setReviewData(review);
        setPvData(Array.isArray(pvResponse) ? pvResponse : (pvResponse?.data || pvResponse || []));
      })
      .catch(console.error)
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [contentId, url]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape" && !showAssignModal) onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose, showAssignModal]);

  const reviewItem = reviewData ? toReviewView(reviewData) : null;
  const assignContent = {
    id: contentId,
    title: `Content ID ${contentId}`,
    live_url: reviewItem?.liveUrl || url,
    employee: reviewItem?.employee,
    type: reviewItem?.type,
    status: reviewItem?.status,
  };

  return (
    <PageOverlay><div className="fixed inset-0 z-[10000]">
      <div className="tdo-dialog-scrim absolute inset-0 bg-black/50" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label="Article details" className="absolute inset-y-0 right-0 z-10 w-full max-w-[560px] bg-dark-bg2 border-l border-dark-border overflow-y-auto shadow-2xl">
        <div className="sticky top-0 z-10 bg-dark-bg2"><PopupHeader crumbs="Articles" kind={<span className="tm-pillbtn">Article</span>} title={<h2 className="tm-ttl">Content ID {contentId}</h2>} review={{ kind: "article", label: "Article details" }} actions={<>
              <button
                onClick={() => setShowAssignModal(true)}
                className="flex items-center gap-1 text-[10px] px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25 border border-emerald-500/20 transition-colors font-medium"
                title="Assign a work order for this article"
              >
                <ClipboardList size={11} /> Assign Task
              </button>
              {url && (
                <a href={url} target="_blank" rel="noreferrer" className="text-[10px] px-2 py-1 rounded-md bg-indigo-500/15 text-indigo-400 hover:bg-indigo-500/25">
                  Open <ExternalLink size={10} className="inline ml-1" />
                </a>
              )}
              <button type="button" aria-label="Close article details" onClick={onClose} className="text-dark-text3 hover:text-dark-text">
                <X size={18} />
              </button>
        </>} /></div>

        <div className="p-4 space-y-4">
          {(<PageLoadingBoundary loading={loading} compact className="[&>.tdo-loading-content]:gap-4" skeleton={<PageSkeleton name="article details"><div className="space-y-4"><SkBlock width={100} height={12} /><div className="space-y-3 rounded-md border border-dark-border p-3"><SkBlock width="65%" height={16} /><SkBlock width="90%" height={10} /><SkBlock width="75%" height={10} /><SkBlock width={90} height={24} /></div><SkChart height={180} /></div></PageSkeleton>}>{loading ? null : (
            <>
              <section className="space-y-2">
                <div className="text-[11px] font-semibold">AI Review</div>
                {hasReview(reviewData) ? (
                  <ReviewDetail data={reviewData} contentId={contentId} onRefresh={refreshReview} />
                ) : (
                  <EmptyReviewState contentId={contentId} onReviewed={refreshReview} />
                )}
              </section>

              <section>
                <div className="flex items-center justify-between mb-2">
                  <div className="text-[11px] font-semibold flex items-center gap-2">
                    <BarChart2 size={12} /> Pageviews (30d)
                  </div>
                </div>
                {pvData.length > 0 ? (
                  <ResponsiveContainer width="100%" height={180}>
                    <AreaChart data={pvData}>
                      <defs>
                        <linearGradient id="pvGradBlog" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#6366f1" stopOpacity={0.35} />
                          <stop offset="100%" stopColor="#6366f1" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                      <XAxis dataKey="date" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
                      <YAxis tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} />
                      <Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 11 }} />
                      <Area type="monotone" dataKey="pageviews" stroke="#6366f1" fill="url(#pvGradBlog)" strokeWidth={2} />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-40 flex items-center justify-center text-dark-text3 text-xs">No analytics data</div>
                )}
              </section>
            </>
          )}</PageLoadingBoundary>)}
        </div>
      </div>

      {showAssignModal && (
        <ContentWorkOrderModal
          content={assignContent}
          onClose={() => setShowAssignModal(false)}
          onSuccess={() => setShowAssignModal(false)}
        />
      )}
    </div></PageOverlay>
  );
}

function toReviewView(data: any | ReviewListItem) {
  if ("review_status" in data) {
    return {
      liveUrl: data.live_url,
      employee: data.employee,
      type: data.type,
      process: data.process,
      teamLabel: data.team_label,
      status: data.review_status,
      score: data.score,
      grade: data.grade,
      recommendation: data.recommendation,
      reviewJson: data.review_json,
      error: data.error,
      startedAt: data.started_at,
      completedAt: data.completed_at,
      date: data.date,
    };
  }

  const review = data.review;
  return {
    liveUrl: data.live_url,
    employee: data.employee,
    type: data.type,
    process: data.process,
    teamLabel: data.team,
    status: review?.status,
    score: review?.score,
    grade: review?.grade,
    recommendation: review?.recommendation,
    reviewJson: review?.review_json,
    error: review?.error,
    startedAt: review?.started_at,
    completedAt: review?.completed_at,
    date: data.date,
  };
}

function ReviewDetail({
  data,
  contentId,
  onRefresh,
}: {
  data: any | ReviewListItem;
  contentId: number;
  onRefresh: () => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [running, setRunning] = useState(false);

  const item = toReviewView(data);
  const reviewJson = typeof item.reviewJson === "object" && item.reviewJson !== null
    ? item.reviewJson as Record<string, any>
    : null;
  const rubric = item.type ? (RUBRIC_BY_TYPE[item.type] || CONTENT_RUBRIC) : CONTENT_RUBRIC;
  const status = item.status as string | undefined;
  const inFlight = status === "pending" || status === "running" || running;
  const failed = status === "failed";
  const done = status === "completed";
  const score = item.score ?? 0;
  const passedGate = done && score >= 70;

  const handleRerun = async () => {
    try {
      setRunning(true);
      await api.triggerContentReview(contentId);
      await pollReview(contentId);
      onRefresh();
    } catch (e: any) {
      alert(e?.message || "Failed to trigger review");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="bg-dark-bg3 border border-dark-border rounded-lg p-3 text-xs">
      <div className="flex items-center gap-2 flex-wrap text-xs">
        <ArrowRight size={11} className="text-dark-text3 shrink-0" />
        <span className="font-medium text-dark-text">{item.employee || "AI"}</span>
        <span className="text-dark-text3">
          {item.completedAt
            ? new Date(item.completedAt).toLocaleString()
            : item.startedAt
              ? `started ${new Date(item.startedAt).toLocaleString()}`
              : item.date || "-"}
        </span>
        {done && (
          <span className={`text-sm font-bold border rounded-full px-3 py-1 ${passedGate ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30" : "bg-red-500/15 text-red-400 border-red-500/30"}`}>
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
        {item.teamLabel && (
          <span className="text-[9px] uppercase tracking-wider text-cyan-400 bg-cyan-500/10 border border-cyan-500/30 rounded px-1.5 py-0.5">
            {item.teamLabel}
          </span>
        )}
        {item.recommendation && (
          <span className={`text-[9px] font-semibold uppercase tracking-wider rounded-full px-2 py-0.5 border ${REC_COLOR[item.recommendation] || ""}`}>
            {item.recommendation}
          </span>
        )}
        {item.liveUrl && (
          <a href={item.liveUrl} target="_blank" rel="noreferrer" className="ml-auto text-[10px] text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1">
            <span className="truncate max-w-[220px]">{prettyUrl(item.liveUrl)}</span>
            <ExternalLink size={9} className="shrink-0"/>
          </a>
        )}
      </div>

      {reviewJson?.summary && (
        <p className="text-xs text-dark-text2 mt-2 leading-relaxed">{reviewJson.summary}</p>
      )}
      {failed && item.error && <p className="text-xs text-red-400 mt-2">{item.error}</p>}

      {done && reviewJson && (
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
              <div className="grid grid-cols-2 gap-x-6 gap-y-2.5">
                {rubric.map(([key, label]) => {
                  const value = Number(reviewJson[key] ?? 0);
                  const pct = Math.min(100, Math.max(0, (value / 25) * 100));
                  return (
                    <div key={key}>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="text-dark-text2 font-medium">{label}</span>
                        <span className="text-dark-text3 tabular-nums">{value}/25</span>
                      </div>
                      <div className="h-1.5 bg-dark-bg2 rounded-full overflow-hidden">
                        <div className={`h-full rounded-full transition-all ${barCls(value)}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-6">
                {Array.isArray(reviewJson.strengths) && reviewJson.strengths.length > 0 && (
                  <div>
                    <div className="text-[11px] font-semibold text-emerald-400 mb-1.5 inline-flex items-center gap-1">
                      <CheckCircle2 size={11} /> Strengths
                    </div>
                    <ul className="text-[11px] text-dark-text2 space-y-1 leading-snug">
                      {reviewJson.strengths.map((text: string, i: number) => (
                        <li key={i} className="flex gap-1.5">
                          <span className="text-dark-text3 shrink-0">•</span>
                          <span>{text}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {Array.isArray(reviewJson.improvements) && reviewJson.improvements.length > 0 && (
                  <div>
                    <div className="text-[11px] font-semibold text-amber-400 mb-1.5 inline-flex items-center gap-1">
                      <ArrowRight size={11} /> Areas to Improve
                    </div>
                    <ul className="text-[11px] text-dark-text2 space-y-1 leading-snug">
                      {reviewJson.improvements.map((text: string, i: number) => (
                        <li key={i} className="flex gap-1.5">
                          <span className="text-dark-text3 shrink-0">•</span>
                          <span>{text}</span>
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

      <div className="mt-3 flex items-center gap-2">
        <button aria-busy={inFlight}
          onClick={handleRerun}
          disabled={inFlight}
          className="text-[11px] flex items-center gap-1.5 px-3 py-1.5 rounded bg-dark-bg2 border border-dark-border text-dark-text2 hover:border-cyan-500/40 hover:text-cyan-300 disabled:opacity-50 disabled:cursor-not-allowed"
          title={done ? "Re-run AI review" : "Run AI review"}
        >
          {inFlight
            ? <><RefreshCw size={11}/> Re-running...</>
            : <><RefreshCw size={11}/> Re-run Review</>}
        </button>
      </div>
    </div>
  );
}

function EmptyReviewState({
  contentId,
  onReviewed,
}: {
  contentId: number;
  onReviewed: () => void;
}) {
  const [running, setRunning] = useState(false);

  const handleRun = async () => {
    try {
      setRunning(true);
      await api.triggerContentReview(contentId);
      await pollReview(contentId);
      onReviewed();
    } catch (e: any) {
      alert(e?.message || "Failed to trigger review");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="bg-dark-bg3 border border-dark-border rounded-lg p-4">
      <div className="text-dark-text3 text-xs">No review data for this content row yet.</div>
      <button aria-busy={running}
        onClick={handleRun}
        disabled={running}
        className="mt-3 text-[11px] flex items-center gap-1.5 px-3 py-1.5 rounded bg-dark-bg2 border border-dark-border text-dark-text2 hover:border-cyan-500/40 hover:text-cyan-300 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {running
          ? <><RefreshCw size={11}/> Reviewing...</>
          : <><RefreshCw size={11}/> Run AI Review</>}
      </button>
    </div>
  );
}
