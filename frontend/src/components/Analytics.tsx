import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import PageSkeleton from "./ui/PageSkeleton";
import { SkBlock } from "./ui/SkeletonPrimitives";
import { useState, useEffect, useRef } from "react";
import { api } from "../lib/api";
import { RefreshCw, Sparkles } from "lucide-react";
import { XAxis, YAxis, Tooltip, ResponsiveContainer, AreaChart, Area } from "recharts";
import BlogTopicsSection from "./BlogTopicsSection";
import Reports from "./Reports";

// ─────────────────────────────────────────────────────────────────────────────
// Analytics tab — rendered inside ContentPage when its tab === "analytics".
// ContentPage owns the page chrome (header, tab bar, date picker); this
// component only renders the three rows of analytics content:
//   Row 1: Blog Topic Ideas (BlogTopicsSection)
//   Row 2: Top 5 blogs + 30-day snapshot panel
//   Row 3: AI deep-analysis card
// ─────────────────────────────────────────────────────────────────────────────

function AnalysisSkeleton() {
  return <PageSkeleton name="AI analysis">
    <div className="space-y-4">
      <div className="space-y-2 rounded-lg border border-dark-border p-3"><SkBlock width="90%" height={12} /><SkBlock width="60%" height={12} /></div>
      {[0, 1].map(section => <div key={section} className="space-y-2">
        <SkBlock width={140} height={10} />
        {[0, 1, 2].map(row => <div key={row} className="space-y-2 rounded-lg bg-dark-bg3/30 p-3">
          <SkBlock width="55%" height={12} /><SkBlock width="95%" height={10} /><SkBlock width="80%" height={10} />
        </div>)}
      </div>)}
    </div>
  </PageSkeleton>;
}

function SnapshotSkeleton() {
  return (
    <PageSkeleton name="blog snapshot">
      <div className="card flex flex-col gap-2">
        <SkBlock width={90} height={14} />
        <div className="space-y-2 rounded-lg bg-dark-bg3/30 p-2">
          <SkBlock width={140} height={9} />
          {[0, 1, 2, 3, 4].map(row => (
            <div key={row} className="space-y-1">
              <div className="flex justify-between"><SkBlock width="65%" height={10} /><SkBlock width={28} height={10} /></div>
              <SkBlock width="100%" height={row === 4 ? 42 : 28} />
            </div>
          ))}
        </div>
        <div className="space-y-2 rounded-lg border border-dark-border p-2.5">
          <SkBlock width={140} height={9} />
          {[0, 1, 2, 3, 4].map(row => (
            <div key={row} className="space-y-1">
              <div className="flex justify-between"><SkBlock width="68%" height={10} /><SkBlock width={36} height={10} /></div>
              <SkBlock width="85%" height={4} />
            </div>
          ))}
        </div>
      </div>
    </PageSkeleton>
  );
}

const SECTION_COLORS = ["#6366f1", "#8b5cf6", "#22c55e", "#f59e0b", "#06b6d4", "#ec4899"];

type TopBlog = { url: string; total_views: number; total_sessions: number; total_users: number };

type BlogInsights = {
  site: { days: number; total_blogs_tracked: number; avg_views_per_blog: number };
  top_blogs: Array<{
    url: string; views: number; sessions: number; users: number;
    section: string; slug: string; keywords: string[]; signals: string[];
    vs_site_avg: number | null; users_per_session: number; return_rate: number;
  }>;
  patterns: {
    recurring_keywords: Array<{ keyword: string; appears_in: number; combined_views: number }>;
    format_signals: Array<{ signal: string; appears_in: number }>;
    section_breakdown: Array<{ section: string; in_top: number; share: number; site_total_views: number }>;
    avg_users_per_session: number;
  };
  recommendations: string[];
};

type BlogMetric = {
  url: string;
  pageviews: number;
  users: number;
  sessions: number;
  engagement_seconds: number;
  avg_engagement_per_user: number;
  purchase_revenue: number;
  transactions: number;
};

type RevenueBlog = {
  url: string;
  revenue: number;
  transactions: number;
  sessions: number;
  users: number;
  pageviews: number;
};

type BlogSnapshot = {
  days: number;
  trends: Record<string, Array<{ date: string; pageviews: number }>>;
  metrics: Record<string, BlogMetric>;
  revenue_leader: BlogMetric | null;
  revenue_blogs: RevenueBlog[];
  time_leader: BlogMetric | null;
  ga4_error: string | null;
};

type AIInsights = {
  headline: string;
  winning_factors: Array<{ factor: string; explanation: string; evidence: string[] }>;
  per_blog: Array<{ rank: number; url: string; why_winning: string }>;
  recommendations: Array<{
    title: string; action: string;
    expected_impact: "low" | "medium" | "high";
    effort: "low" | "medium" | "high";
  }>;
  watch_outs: string[];
  _meta?: { model: string; input_tokens: number; output_tokens: number };
};

function blogTitleFromUrl(url: string): string {
  const slug = url.split("/").filter(Boolean).pop() || url;
  return slug.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

interface AnalyticsProps {
  showTopicIdeas?: boolean;
}

export default function Analytics({ showTopicIdeas = true }: AnalyticsProps) {
  const [topBlogs, setTopBlogs] = useState<TopBlog[]>([]);
  const [insights, setInsights] = useState<BlogInsights | null>(null);
  const [snapshot, setSnapshot] = useState<BlogSnapshot | null>(null);
  const [aiInsights, setAiInsights] = useState<AIInsights | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const autoAnalysisStarted = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [b, ins, snap, cachedAi] = await Promise.all([
          api.getTopBlogs(30, 5).catch(() => []) as Promise<TopBlog[]>,
          api.getBlogInsights(30, 5).catch(() => null) as Promise<BlogInsights | null>,
          api.getBlogSnapshot(30, 5).catch(() => null) as Promise<BlogSnapshot | null>,
          api.getCachedBlogInsightsAI(30, 5).catch(() => null) as Promise<AIInsights | null>,
        ]);
        if (cancelled) return;
        setTopBlogs(b);
        setInsights(ins);
        setSnapshot(snap);
        if (cachedAi) setAiInsights(cachedAi);
      } catch (e) {
        console.error(e);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  async function generateAIInsights(force = false) {
    setAiLoading(true);
    setAiError(null);
    try {
      const result = await api.generateBlogInsightsAI(30, 5, force) as AIInsights;
      setAiInsights(result);
    } catch (e: any) {
      setAiError(e?.message || "Failed to generate AI insights");
    } finally {
      setAiLoading(false);
    }
  }

  useEffect(() => {
    if (showTopicIdeas || autoAnalysisStarted.current) return;
    autoAnalysisStarted.current = true;
    generateAIInsights(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showTopicIdeas]);

  const renderAiAnalysisSideCard = () => (
    <div className="card h-full flex flex-col">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <span className="w-1 h-4 bg-gradient-to-b from-violet-500 to-indigo-500 rounded-full" />
            <Sparkles size={13} className="text-violet-400" />
            AI Analysis
          </h3>
          <p className="text-[10px] text-dark-text3 mt-0.5">Why these blogs are winning</p>
        </div>
        <button aria-busy={aiLoading} style={{ width: aiLoading ? "auto" : undefined, paddingInline: aiLoading ? 8 : undefined, gap: 6 }}
          onClick={() => generateAIInsights(true)}
          disabled={aiLoading}
          className="flex items-center justify-center w-9 h-9 rounded-lg bg-gradient-to-br from-violet-500/15 to-indigo-500/15 hover:from-violet-500/30 hover:to-indigo-500/30 border border-violet-500/25 text-violet-300 disabled:opacity-50"
          title="Regenerate"
        >
          <RefreshCw size={16} /> <span className={aiLoading ? "text-[10px]" : "sr-only"}>{aiLoading ? "Analyzing…" : "Regenerate"}</span>
        </button>
      </div>

      {!aiInsights && !aiLoading && !aiError && (
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <div className="w-11 h-11 rounded-full bg-gradient-to-br from-violet-500/20 to-indigo-500/20 flex items-center justify-center mb-3">
            <Sparkles size={20} className="text-violet-400" />
          </div>
          <p className="text-sm text-dark-text font-medium mb-1">Deep Analysis</p>
          <p className="text-[11px] text-dark-text3 max-w-sm mb-4">
            Generate winning factors and prioritized content recommendations.
          </p>
          <button
            onClick={() => generateAIInsights(false)}
            disabled={aiLoading}
            className="btn-primary disabled:opacity-50 bg-gradient-to-r from-violet-500 to-indigo-500 hover:from-violet-600 hover:to-indigo-600 border-0 px-4 py-2 text-[12px]"
          >
            <Sparkles size={14} /> Run Deep Analysis
          </button>
        </div>
      )}

      

      {aiError && (
        <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-[11px] text-red-300">
          {aiError}
        </div>
      )}

      <PageLoadingBoundary loading={aiLoading && !aiInsights} error={Boolean(aiError)} compact skeleton={<AnalysisSkeleton />}>{aiInsights && (
        <div className="space-y-3 flex-1">
          <div className="p-2.5 rounded-lg bg-gradient-to-r from-violet-500/10 to-indigo-500/10 border border-violet-500/20">
            <p className="text-[11.5px] text-dark-text leading-relaxed font-medium">{aiInsights.headline}</p>
          </div>

          <div>
            <div className="text-[10px] font-semibold text-dark-text3 uppercase tracking-wider mb-2">Winning factors</div>
            <div className="space-y-1.5">
              {aiInsights.winning_factors.slice(0, 3).map((wf, i) => (
                <div key={i} className="p-2.5 rounded-lg bg-dark-bg3/30 border-l-2 border-violet-500/50">
                  <div className="text-[12px] font-semibold text-dark-text mb-1">{wf.factor}</div>
                  <p className="text-[10.5px] text-dark-text2 leading-relaxed">{wf.explanation}</p>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="text-[10px] font-semibold text-dark-text3 uppercase tracking-wider mb-2">Recommendations</div>
            <div className="space-y-1.5">
              {aiInsights.recommendations.slice(0, 3).map((rec, i) => (
                <div key={i} className="p-2 rounded-lg bg-dark-bg3/30">
                  <div className="text-[11.5px] font-semibold text-dark-text mb-1">{i + 1}. {rec.title}</div>
                  <p className="text-[10.5px] text-dark-text2 leading-relaxed">{rec.action}</p>
                </div>
              ))}
            </div>
          </div>

          {aiInsights._meta && (
            <div className="text-[9px] text-dark-text3 text-right border-t border-dark-border pt-2">
              {aiInsights._meta.model} Â· {aiInsights._meta.input_tokens + aiInsights._meta.output_tokens} tokens
            </div>
          )}
        </div>
      )}</PageLoadingBoundary>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* ── Row 1: Blog Topic Generator (Google Trends + Claude) ── */}
      {showTopicIdeas && <BlogTopicsSection />}

      {/* ── Row 2: Top 5 bar chart + Snapshot panel ── */}
      <div className="grid grid-cols-[1.6fr_1fr] gap-4 items-stretch">
        {/* Top 5 Blogs — premium card-style ranking */}
        <div className="card h-full">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold">Top 5 Most Viewed Blogs</h3>
              <p className="text-[10px] text-dark-text3">Last 30 days · click any row to open</p>
            </div>
            {topBlogs.length > 0 && (
              <div className="text-right">
                <div className="text-[9px] uppercase tracking-wider text-dark-text3">Combined</div>
                <div className="text-base font-bold text-dark-text">
                  {topBlogs.reduce((s, b) => s + b.total_views, 0).toLocaleString()}
                </div>
              </div>
            )}
          </div>
          {topBlogs.length > 0 ? (
            <div className="space-y-2.5">
              {(() => {
                const maxViews = Math.max(...topBlogs.map(b => b.total_views));
                const fmtTime = (s: number) => {
                  if (!s || s <= 0) return null;
                  if (s < 60) return `${Math.round(s)}s`;
                  const m = Math.floor(s / 60);
                  const r = Math.round(s % 60);
                  return r === 0 ? `${m}m` : `${m}m ${r}s`;
                };
                return topBlogs.map((b, i) => {
                  const enriched = insights?.top_blogs.find(x => x.url === b.url);
                  const section = enriched?.section ?? (b.url.split("/")[2] || "—");
                  const pct = (b.total_views / maxViews) * 100;
                  const color = SECTION_COLORS[i % SECTION_COLORS.length];
                  const impressions = snapshot?.metrics?.[b.url]?.users ?? 0;
                  const engageSec = snapshot?.metrics?.[b.url]?.avg_engagement_per_user ?? 0;
                  const engageStr = fmtTime(engageSec);
                  return (
                    <a
                      key={b.url}
                      href={`https://www.thedressoutlet.com${b.url}`}
                      target="_blank"
                      rel="noreferrer"
                      className="group block relative p-3 rounded-xl bg-dark-bg3/30 hover:bg-dark-bg3/60 border border-dark-border/40 hover:border-dark-border transition-all duration-200 hover:translate-x-0.5"
                    >
                      <div className="absolute left-0 top-2 bottom-2 w-1 rounded-full opacity-60 group-hover:opacity-100 transition-opacity"
                        style={{ background: color }} />

                      <div className="flex items-center gap-3 pl-2">
                        <div
                          className="relative w-9 h-9 rounded-lg flex items-center justify-center shrink-0 shadow-lg"
                          style={{
                            background: `linear-gradient(135deg, ${color}, ${color}aa)`,
                            boxShadow: `0 4px 12px ${color}40`,
                          }}
                        >
                          <span className="text-sm font-bold text-white">{i + 1}</span>
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <span className="text-[12.5px] font-semibold text-dark-text group-hover:text-indigo-300 transition-colors truncate">
                              {blogTitleFromUrl(b.url)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 mb-1.5">
                            <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded font-semibold capitalize"
                              style={{ background: `${color}20`, color: color }}>
                              {section}
                            </span>
                            {impressions > 0 && (
                              <span className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                                {impressions.toLocaleString()} impressions
                              </span>
                            )}
                            <span className="text-[9px] text-dark-text3">
                              · {b.total_sessions.toLocaleString()} sessions
                            </span>
                          </div>
                          <div className="h-1.5 bg-dark-bg3/60 rounded-full overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-500 ease-out"
                              style={{
                                width: `${pct}%`,
                                background: `linear-gradient(90deg, ${color}88, ${color})`,
                                boxShadow: `0 0 8px ${color}80`,
                              }}
                            />
                          </div>
                        </div>

                        <div className="text-right shrink-0 pl-2 flex items-center gap-3">
                          <div>
                            <div className="text-lg font-bold tabular-nums leading-tight" style={{ color }}>
                              {b.total_views.toLocaleString()}
                            </div>
                            <div className="text-[8.5px] uppercase tracking-wider text-dark-text3">views</div>
                          </div>
                          {engageStr && (
                            <div className="border-l border-dark-border/50 pl-3">
                              <div className="text-base font-bold tabular-nums text-violet-300 leading-tight flex items-center gap-1">
                                <span className="text-[10px]">⏱</span>{engageStr}
                              </div>
                              <div className="text-[8.5px] uppercase tracking-wider text-dark-text3">avg time</div>
                            </div>
                          )}
                        </div>
                      </div>
                    </a>
                  );
                });
              })()}
            </div>
          ) : (
            <div className="h-[220px] flex items-center justify-center text-dark-text3 text-xs">
              No blog data yet.
            </div>
          )}
        </div>

        {/* Snapshot panel */}
        {showTopicIdeas ? (
          <PageLoadingBoundary loading={snapshot === null} compact skeleton={<SnapshotSkeleton />}>
          {
          snapshot && topBlogs.length > 0 ? (
          <div className="card flex flex-col gap-2 overflow-hidden">
            <h3 className="text-sm font-semibold">Snapshot</h3>

            {/* CARD 1: 30-day trend per top blog — compact date-aware sparklines */}
            <div className="bg-dark-bg3/30 rounded-lg p-2">
              <div className="text-[9px] uppercase tracking-wider text-dark-text3 mb-1.5 font-semibold">30-day trend · per blog</div>
              <div className="space-y-2">
                {topBlogs.map((b, i) => {
                  const trend = snapshot.trends[b.url] || [];
                  const color = SECTION_COLORS[i % SECTION_COLORS.length];
                  const isLast = i === topBlogs.length - 1;
                  return (
                    <div key={b.url}>
                      <div className="flex items-center justify-between mb-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[9px] font-bold text-dark-text3">#{i + 1}</span>
                          <span className="text-[9.5px] text-dark-text2 truncate" title={blogTitleFromUrl(b.url)}>
                            {blogTitleFromUrl(b.url)}
                          </span>
                        </div>
                        <span className="text-[9.5px] font-bold tabular-nums shrink-0 pl-1" style={{ color }}>
                          {b.total_views.toLocaleString()}
                        </span>
                      </div>
                      {trend.length > 1 ? (
                        <ResponsiveContainer width="100%" height={isLast ? 42 : 28}>
                          <AreaChart data={trend} margin={{ top: 2, right: 2, left: -32, bottom: 0 }}>
                            <defs>
                              <linearGradient id={`trend${i}`} x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor={color} stopOpacity={0.45} />
                                <stop offset="100%" stopColor={color} stopOpacity={0} />
                              </linearGradient>
                            </defs>
                            <XAxis
                              dataKey="date"
                              tick={isLast ? { fontSize: 7, fill: "rgb(var(--chart-axis))" } : false}
                              tickLine={false}
                              axisLine={false}
                              interval="preserveStartEnd"
                              minTickGap={32}
                              tickFormatter={(d: string) => d.slice(5)}
                              height={isLast ? 14 : 0}
                            />
                            <YAxis hide domain={[0, "auto"]} />
                            <Tooltip
                              cursor={{ stroke: color, strokeWidth: 1, strokeDasharray: "2 2" }}
                              contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 6, fontSize: 10, padding: "3px 6px" }}
                              labelStyle={{ color: "rgb(var(--text-secondary))", fontSize: 9 }}
                              formatter={(v: number) => [v.toLocaleString(), "Views"]}
                            />
                            <Area
                              type="monotone"
                              dataKey="pageviews"
                              stroke={color}
                              strokeWidth={1.5}
                              fill={`url(#trend${i})`}
                              activeDot={{ r: 2.5, fill: color, stroke: "rgb(var(--chart-tooltip))", strokeWidth: 1 }}
                            />
                          </AreaChart>
                        </ResponsiveContainer>
                      ) : (
                        <div className="h-[24px] flex items-center text-[9px] text-dark-text3">No trend data</div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* CARD 2: Top 5 blogs by revenue generated */}
            <div className="bg-gradient-to-br from-emerald-500/8 to-emerald-500/4 border border-emerald-500/20 rounded-lg p-2.5">
              <div className="text-[9px] uppercase tracking-wider text-emerald-400/80 mb-2 font-semibold flex items-center gap-1">
                💰 Top blogs by revenue
              </div>
              {snapshot.revenue_blogs && snapshot.revenue_blogs.length > 0 ? (() => {
                const maxRev = Math.max(...snapshot.revenue_blogs.map(r => r.revenue), 1);
                return (
                  <div className="space-y-2">
                    {snapshot.revenue_blogs.slice(0, 5).map((rb, i) => {
                      const pct = (rb.revenue / maxRev) * 100;
                      return (
                        <a
                          key={rb.url}
                          href={`https://www.thedressoutlet.com${rb.url}`}
                          target="_blank"
                          rel="noreferrer"
                          className="block group"
                        >
                          <div className="flex items-center gap-2 mb-0.5">
                            <span className="text-[9px] font-bold text-dark-text3 w-3 shrink-0">{i + 1}</span>
                            <span className="text-[10px] text-dark-text2 group-hover:text-emerald-300 truncate flex-1 min-w-0 transition-colors"
                              title={blogTitleFromUrl(rb.url)}>
                              {blogTitleFromUrl(rb.url)}
                            </span>
                            <span className="text-[10.5px] font-bold text-emerald-400 shrink-0 tabular-nums">
                              ${rb.revenue.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 pl-5">
                            <div className="flex-1 h-1 bg-dark-bg3/60 rounded-full overflow-hidden">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-emerald-500/70 to-emerald-400"
                                style={{ width: `${pct}%`, boxShadow: "0 0 6px rgba(16, 185, 129, 0.5)" }}
                              />
                            </div>
                            <span className="text-[8.5px] text-dark-text3 shrink-0 tabular-nums">
                              {rb.transactions} {rb.transactions === 1 ? "order" : "orders"}
                            </span>
                          </div>
                        </a>
                      );
                    })}
                  </div>
                );
              })() : (
                <div className="py-4 text-center">
                  <p className="text-[11px] text-dark-text2 font-medium mb-1">No revenue data yet</p>
                  <p className="text-[9.5px] text-dark-text3 leading-relaxed">
                    GA4 e-commerce events not configured.<br />Set up <span className="font-mono text-dark-text2">purchase</span> events on /blogs/* sessions to see this.
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="card flex items-center justify-center text-dark-text3 text-xs h-full">
            {snapshot === null ? null : "No data"}
          </div>
          )
          }
          </PageLoadingBoundary>
        ) : (
          renderAiAnalysisSideCard()
        )}
        {!showTopicIdeas && (
          <div className="col-span-full min-w-0">
            <Reports />
          </div>
        )}
      </div>

      {/* ── Row 3: AI Analysis card ── */}
      {showTopicIdeas && insights && insights.top_blogs.length > 0 && (
        <div className="card">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold flex items-center gap-2">
                <span className="w-1 h-4 bg-gradient-to-b from-violet-500 to-indigo-500 rounded-full" />
                <Sparkles size={13} className="text-violet-400" />
                AI Analysis · Why they're winning
              </h3>
              <p className="text-[10px] text-dark-text3 mt-0.5">AI-generated narrative analysis with prioritized recommendations</p>
            </div>
          </div>

          <div>
            {!aiInsights && !aiLoading && !aiError && (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <div className="w-12 h-12 rounded-full bg-gradient-to-br from-violet-500/20 to-indigo-500/20 flex items-center justify-center mb-3">
                  <Sparkles size={22} className="text-violet-400" />
                </div>
                <p className="text-sm text-dark-text font-medium mb-1">Deep Analysis</p>
                <p className="text-[11px] text-dark-text3 max-w-md mb-4">
                  Get a narrative breakdown of winning factors, per-blog reasoning, and prioritized recommendations by impact + effort. Results are cached for 24 hours.
                </p>
                <button
                  onClick={() => generateAIInsights(false)}
                  disabled={aiLoading}
                  className="btn-primary disabled:opacity-50 bg-gradient-to-r from-violet-500 to-indigo-500 hover:from-violet-600 hover:to-indigo-600 border-0 px-4 py-2 text-[12px]"
                >
                  <Sparkles size={14} /> Run Deep Analysis
                </button>
              </div>
            )}

            

            {aiError && (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-[11px] text-red-300">
                {aiError}
              </div>
            )}

            <PageLoadingBoundary loading={aiLoading && !aiInsights} error={Boolean(aiError)} compact skeleton={<AnalysisSkeleton />}>{aiInsights && (
              <div className="space-y-4">
                <div className="flex items-start gap-3">
                  <div className="flex-1 p-3 rounded-lg bg-gradient-to-r from-violet-500/10 to-indigo-500/10 border border-violet-500/20">
                    <p className="text-[12px] text-dark-text leading-relaxed font-medium">{aiInsights.headline}</p>
                  </div>
                  <button aria-busy={aiLoading} style={{ width: aiLoading ? "auto" : undefined, paddingInline: aiLoading ? 8 : undefined, gap: 6 }}
                    onClick={() => generateAIInsights(true)}
                    disabled={aiLoading}
                    className="flex items-center justify-center w-10 h-10 rounded-lg bg-gradient-to-br from-violet-500/15 to-indigo-500/15 hover:from-violet-500/30 hover:to-indigo-500/30 border border-violet-500/25 hover:border-violet-500/50 text-violet-300 hover:text-violet-100 transition-all shrink-0 disabled:opacity-50"
                    title="Regenerate (bypass cache)"
                  >
                    <RefreshCw size={18} /> <span className={aiLoading ? "text-[10px]" : "sr-only"}>{aiLoading ? "Analyzing…" : "Regenerate"}</span>
                  </button>
                </div>

                <div>
                  <div className="text-[10px] font-semibold text-dark-text3 uppercase tracking-wider mb-2">Winning factors</div>
                  <div className="space-y-2">
                    {aiInsights.winning_factors.map((wf, i) => (
                      <div key={i} className="p-3 rounded-lg bg-dark-bg3/30 border-l-2 border-violet-500/50">
                        <div className="text-[12px] font-semibold text-dark-text mb-1">{wf.factor}</div>
                        <p className="text-[11px] text-dark-text2 leading-relaxed mb-2">{wf.explanation}</p>
                        {wf.evidence.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {wf.evidence.map((ev, j) => (
                              <span key={j} className="text-[9px] bg-dark-bg3 text-dark-text3 px-2 py-0.5 rounded font-mono">
                                {ev.length > 60 ? ev.slice(0, 60) + "…" : ev}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-[10px] font-semibold text-dark-text3 uppercase tracking-wider mb-2">
                    Recommendations · prioritized
                  </div>
                  <div className="space-y-1.5">
                    {aiInsights.recommendations.map((rec, i) => {
                      const impactColor = rec.expected_impact === "high" ? "text-emerald-400 bg-emerald-500/15"
                        : rec.expected_impact === "medium" ? "text-amber-400 bg-amber-500/15"
                        : "text-dark-text3 bg-dark-bg3";
                      const effortColor = rec.effort === "low" ? "text-emerald-400 bg-emerald-500/15"
                        : rec.effort === "medium" ? "text-amber-400 bg-amber-500/15"
                        : "text-red-400 bg-red-500/15";
                      return (
                        <div key={i} className="p-2.5 rounded-lg bg-dark-bg3/30 hover:bg-dark-bg3/50 transition-colors">
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="flex items-center justify-center w-4 h-4 rounded-full bg-violet-500/15 text-violet-400 text-[9px] font-bold shrink-0">{i + 1}</span>
                              <span className="text-[11.5px] font-semibold text-dark-text truncate">{rec.title}</span>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <span className={`text-[8.5px] font-bold px-1.5 py-0.5 rounded ${impactColor}`}>{rec.expected_impact}</span>
                              <span className={`text-[8.5px] font-bold px-1.5 py-0.5 rounded ${effortColor}`}>{rec.effort} effort</span>
                            </div>
                          </div>
                          <p className="text-[11px] text-dark-text2 leading-relaxed pl-6">{rec.action}</p>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {aiInsights._meta && (
                  <div className="text-[9px] text-dark-text3 text-right border-t border-dark-border pt-2">
                    {aiInsights._meta.model} · {aiInsights._meta.input_tokens + aiInsights._meta.output_tokens} tokens
                  </div>
                )}
              </div>
            )}</PageLoadingBoundary>
          </div>
        </div>
      )}
    </div>
  );
}
