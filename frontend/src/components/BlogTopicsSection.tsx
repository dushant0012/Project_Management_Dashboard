import {
  RefreshButton, AdjustableColumnsProvider, AdjustableCol, PinnedTableRow
} from "./custom-pages/Filters";

import { useUserPreferenceState } from "../hooks/useUserPreferenceState";

import ColorableTable from "./table/ColorableTable";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import PageSkeleton from "./ui/PageSkeleton";
import { SkTable } from "./ui/SkeletonPrimitives";
import { useState, useEffect, useRef } from "react";
import { api } from "../lib/api";
import {
  RefreshCw,
  Sparkles,
  Globe,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Upload,
} from "lucide-react";
import type { BlogTopicItem } from "../types";

// ─────────────────────────────────────────────────────────────────────────────
// Blog Topic Ideas — AI-generated, driven by Google Trends + Claude.
// Sits at the top of the Analytics tab. Hits:
//   GET  /api/content/blog-topics                — list (most recent first)
//   POST /api/content/blog-topics/generate       — generate 5 new (~30s, ~$0.30)
//   POST /api/content/blog-topics/{id}/status    — accept/written/reject/pending
//   GET  /api/content/blog-topics/trending-scrape — scrape last 4 days from fashion sites
// ─────────────────────────────────────────────────────────────────────────────

interface GenerateResult {
  topics: BlogTopicItem[];
  top_queries: string[];
  rising_queries: string[];
  count: number;
  _meta?: { model: string; input_tokens: number; output_tokens: number };
}

interface ImportedTrendQuery {
  query: string;
  increase: number;
}

interface TrendingPost {
  title: string;
  ai_title?: string;
  url: string;
  source: string;
  source_url: string;
  published_date: string | null;
}

const SOURCE_COLORS: Record<string, { bg: string; text: string; border: string; dot: string }> = {
  "Vogue": { bg: "bg-pink-500/10", text: "text-pink-300", border: "border-pink-500/20", dot: "bg-pink-400" },
  "Who What Wear": { bg: "bg-sky-500/10", text: "text-sky-300", border: "border-sky-500/20", dot: "bg-sky-400" },
  "Fashionista": { bg: "bg-amber-500/10", text: "text-amber-300", border: "border-amber-500/20", dot: "bg-amber-400" },
  "PromGirl": { bg: "bg-emerald-500/10", text: "text-emerald-300", border: "border-emerald-500/20", dot: "bg-emerald-400" },
  "Jovani": { bg: "bg-rose-500/10", text: "text-rose-300", border: "border-rose-500/20", dot: "bg-rose-400" },
  "InStyle": { bg: "bg-indigo-500/10", text: "text-indigo-300", border: "border-indigo-500/20", dot: "bg-indigo-400" },
  "The Zoe Report": { bg: "bg-teal-500/10", text: "text-teal-300", border: "border-teal-500/20", dot: "bg-teal-400" },
};

const DEFAULT_COLOR = { bg: "bg-violet-500/10", text: "text-violet-300", border: "border-violet-500/20", dot: "bg-violet-400" };

function getSourceColor(source: string) {
  return SOURCE_COLORS[source] ?? DEFAULT_COLOR;
}

function formatDate(d: string | null) {
  if (!d) return null;
  try {
    return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return d;
  }
}

// ── Trending From Web Panel ────────────────────────────────────────────────────

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '"' && quoted && next === '"') {
      cell += '"';
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && next === "\n") i++;
      row.push(cell.trim());
      if (row.some(v => v !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some(v => v !== "")) rows.push(row);
  return rows;
}

function parseIncrease(value: string): number {
  const normalized = String(value || "").replace(/,/g, "").replace(/\+/g, "").replace(/%/g, "").trim();
  if (/breakout/i.test(normalized)) return 1000000;
  const match = normalized.match(/-?\d+(\.\d+)?/);
  return match ? Number(match[0]) : 0;
}

function importTrendQueriesFromCsv(text: string): ImportedTrendQuery[] {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];
  const header = rows[0].map(h => h.toLowerCase().trim());
  const queryIdx = header.findIndex(h =>
    ["query", "search query", "top search queries", "rising search queries", "searched"].some(key => h.includes(key))
  );
  const increaseIdx = header.findIndex(h =>
    ["increase", "percentage", "growth", "change", "rising"].some(key => h.includes(key))
  );
  const valueIdx = header.findIndex(h => ["value", "score"].some(key => h.includes(key)));
  const qIndex = queryIdx >= 0 ? queryIdx : 0;
  const iIndex = increaseIdx >= 0 ? increaseIdx : valueIdx >= 0 ? valueIdx : 1;
  const merged = new Map<string, ImportedTrendQuery>();

  for (const row of rows.slice(1)) {
    const query = (row[qIndex] || "").trim();
    if (!query || /^query$/i.test(query)) continue;
    const increase = parseIncrease(row[iIndex] || "");
    const key = query.toLowerCase();
    const existing = merged.get(key);
    if (!existing || increase > existing.increase) merged.set(key, { query, increase });
  }

  return Array.from(merged.values()).sort((a, b) => b.increase - a.increase);
}

export const BLOG_TOPIC_PIN_TABLES = {
  webTopics: { label: "Blog Topic Ideas - Web", columns: [{ key: "topic", label: "Topic Idea" }, { key: "url", label: "URL" }, { key: "source", label: "Source" }, { key: "date", label: "Date" }] },
  aiTopics: { label: "Blog Topic Ideas - AI", columns: [{ key: "topic", label: "Topic Idea" }, { key: "category", label: "Category" }, { key: "keyword", label: "Trending Keyword" }, { key: "status", label: "Status" }] },
};
export type BlogTopicPinTable = keyof typeof BLOG_TOPIC_PIN_TABLES;
type BlogTopicPinProps = { pinnedByTable?: Partial<Record<BlogTopicPinTable, string[]>>; onPinTableChange?: (table: BlogTopicPinTable) => void };

interface TrendingPanelProps extends BlogTopicPinProps {
  customWordsMode: boolean;
  importedKeywords: string[];
  importedTrendQueries: ImportedTrendQuery[];
  generating: boolean;
  fileInputRef: React.MutableRefObject<HTMLInputElement | null>;
  showAiTopics: boolean;
  hasAiTopics: boolean;
  aiTopics: BlogTopicItem[];
  onImportJson: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onImportCsv: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onGenerateTopics: () => void;
  onViewChange: (v: boolean) => void;
  onAiStatusChange: (id: number, status: string) => void;
  children?: React.ReactNode;
}

function TrendingFromWebPanel({
  customWordsMode, importedKeywords, generating,
  importedTrendQueries, fileInputRef, onImportJson, onImportCsv, onGenerateTopics,
  showAiTopics, hasAiTopics, aiTopics, onViewChange, onAiStatusChange, children, pinnedByTable = {},
}: TrendingPanelProps) {
  const [aiTopicOrder, setAiTopicOrder] = useUserPreferenceState<string[]>("content.aiTopics.columnOrder", BLOG_TOPIC_PIN_TABLES.aiTopics.columns.map(column => column.key));
  const [webTopicOrder, setWebTopicOrder] = useUserPreferenceState<string[]>("content.webTopics.columnOrder", BLOG_TOPIC_PIN_TABLES.webTopics.columns.map(column => column.key));

  const [posts, setPosts] = useState<TrendingPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [activeSource, setActiveSource] = useState<string>("All");
  const [scrapedAt, setScrapedAt] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.getTrendingBlogPosts(4, false, true);
        if (!cancelled) {
          setPosts(res.posts || []);
          setScrapedAt(res.scraped_at || null);
          if (Object.keys(res.errors || {}).length > 0) {
            const errSites = Object.keys(res.errors).join(", ");
            setError(`Could not reach: ${errSites}. Showing partial results.`);
          }
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message || "Failed to fetch trending posts");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  async function handleRefresh() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getTrendingBlogPosts(4, true, true);
      setPosts(res.posts || []);
      setScrapedAt(res.scraped_at || null);
    } catch (e: any) {
      setError(e?.message || "Refresh failed");
    } finally {
      setLoading(false);
    }
  }

  // All unique sources
  const sources = ["All", ...Array.from(new Set(posts.map(p => p.source)))];

  const filtered = activeSource === "All"
    ? posts
    : posts.filter(p => p.source === activeSource);

  return (
    <div className="mt-4 rounded-xl border border-dark-border bg-dark-bg2 overflow-hidden shadow-sm">
      {/* Header */}
      <div
        className="flex items-center justify-between px-3.5 py-2.5 bg-dark-bg3/50 border-b border-dark-border cursor-pointer"
        onClick={() => setCollapsed(v => !v)}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <div style={{
            width: "26px", height: "26px", borderRadius: "8px",
            background: "linear-gradient(135deg,rgba(236,72,153,0.25),rgba(139,92,246,0.25))",
            display: "flex", alignItems: "center", justifyContent: "center",
          }}>
            <Globe size={13} style={{ color: "#f472b6" }} />
          </div>
          <div>
            <div className="text-xs font-semibold text-dark-text flex items-center gap-1.5">
              Blog Topic Ideas
              {!loading && posts.length > 0 && (
                <span style={{
                  fontSize: "10px", fontWeight: 600,
                  background: "rgba(236,72,153,0.15)", color: "#f472b6",
                  border: "1px solid rgba(236,72,153,0.25)", borderRadius: "9999px",
                  padding: "1px 7px",
                }}>
                  {posts.length} posts
                </span>
              )}
            </div>
            <div className="text-[10px] text-dark-text3">
              Last 4 days · Vogue · WWW · Fashionista · PromGirl · Jovani · InStyle · Zoe Report
              {scrapedAt && (
                <> · refreshed {new Date(scrapedAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}</>
              )}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }} onClick={e => e.stopPropagation()}>
          {/* View toggle */}
          {hasAiTopics && (
            <button onClick={() => onViewChange(!showAiTopics)}
              style={{
                display: "flex", alignItems: "center", gap: "4px", fontSize: "9px", padding: "4px 8px", borderRadius: "6px",
                cursor: "pointer", whiteSpace: "nowrap", fontWeight: 500,
                background: "rgba(99,102,241,0.1)", color: "#818cf8", border: "1px solid rgba(99,102,241,0.2)"
              }}>
              {showAiTopics ? "Scraped" : "AI Ideas"}
            </button>
          )}

          {/* Import CSV / JSON */}
          <input ref={fileInputRef} type="file" accept=".csv,.json" multiple style={{ display: "none" }} onChange={(e) => {
            const file = e.target.files?.[0];
            if (file?.name.toLowerCase().endsWith(".csv")) onImportCsv(e);
            else onImportJson(e);
          }} />
          <button onClick={() => fileInputRef.current?.click()}
            style={{
              display: "flex", alignItems: "center", gap: "4px", fontSize: "9px", padding: "4px 8px", borderRadius: "6px",
              background: "rgba(139,92,246,0.1)", color: "#a78bfa", border: "1px solid rgba(139,92,246,0.2)", cursor: "pointer", whiteSpace: "nowrap"
            }}>
            <Upload size={9} /> CSV
          </button>

          {/* Keywords badge */}
          {importedTrendQueries.length > 0 ? (
            <span style={{
              fontSize: "9px", padding: "2px 6px", borderRadius: "9999px",
              background: "rgba(251,191,36,0.1)", color: "#fbbf24", border: "1px solid rgba(251,191,36,0.2)", whiteSpace: "nowrap"
            }}
              title={`Top increase: ${importedTrendQueries[0]?.query} +${importedTrendQueries[0]?.increase}%`}>
              {importedTrendQueries.length} trends
            </span>
          ) : importedKeywords.length > 0 && (
            <span style={{
              fontSize: "9px", padding: "2px 6px", borderRadius: "9999px",
              background: "rgba(99,102,241,0.1)", color: "#818cf8", border: "1px solid rgba(99,102,241,0.2)", whiteSpace: "nowrap"
            }}>
              {importedKeywords.length} kw
            </span>
          )}

          {/* Generate */}
          <button
            onClick={onGenerateTopics}
            disabled={generating || importedTrendQueries.length === 0} aria-busy={generating}
            title={importedTrendQueries.length === 0 ? "Import CSV first" : "Generate 10 topics from imported CSV trends"}
            style={{
              display: "flex", alignItems: "center", gap: "4px", fontSize: "9px", padding: "4px 10px", borderRadius: "6px",
              background: generating || importedTrendQueries.length === 0 ? "rgba(100,116,139,0.1)" : "linear-gradient(135deg,rgba(99,102,241,0.25),rgba(139,92,246,0.25))",
              color: generating || importedTrendQueries.length === 0 ? "rgb(var(--text-muted))" : "#a78bfa", border: "1px solid rgba(139,92,246,0.25)",
              cursor: generating || importedTrendQueries.length === 0 ? "not-allowed" : "pointer", fontWeight: 600, opacity: generating ? 0.6 : 1
            }}>
            <Sparkles size={9} />
            {generating ? "Generating…" : "10 Topics"}
          </button>

          <RefreshButton onRefresh={handleRefresh} refreshing={loading} />

          <div onClick={() => setCollapsed(v => !v)} style={{ color: "rgb(var(--text-muted))", cursor: "pointer" }}>
            {collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </div>
        </div>
      </div>

      {!collapsed && (
        <div style={{ padding: "12px 14px" }}>
          {/* Error */}
          {error && (
            <div style={{
              display: "flex", alignItems: "center", gap: "6px",
              padding: "8px 10px", borderRadius: "8px", marginBottom: "10px",
              background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.2)",
              fontSize: "10px", color: "#fbbf24",
            }}>
              <AlertCircle size={11} style={{ flexShrink: 0 }} />
              {error}
            </div>
          )}

          {children}
          {showAiTopics ? (
            /* AI-generated topics table — same format as scraped */
            <div style={{ overflowX: "auto" }}>
              <AdjustableColumnsProvider scope="content.aiTopics" columns={BLOG_TOPIC_PIN_TABLES.aiTopics.columns.map(column => ({ ...column, width: column.key === "topic" ? 360 : column.key === "url" || column.key === "keyword" ? 260 : 160 }))} order={aiTopicOrder} onOrderChange={setAiTopicOrder} locked={pinnedByTable.aiTopics || []}><ColorableTable id="BlogTopicsSection-1"><table data-fixed-columns className="w-full min-w-[900px] border-separate border-spacing-0 text-[11px] table-fixed">
                <colgroup>{[...(pinnedByTable.aiTopics || []), ...aiTopicOrder.filter(key => !(pinnedByTable.aiTopics || []).includes(key))].map(key => <AdjustableCol key={key} columnKey={key} defaultWidth={key === "topic" ? 360 : key === "url" || key === "keyword" ? 260 : 160} />)}</colgroup>
                <thead>
                  <PinnedTableRow columnKeys={BLOG_TOPIC_PIN_TABLES.aiTopics.columns.map(column => column.key)} order={aiTopicOrder} pinned={pinnedByTable.aiTopics || []} style={{ borderBottom: "1px solid rgba(255,255,255,0.07)" }}>
                    {["TOPIC IDEA", "CATEGORY", "TRENDING KEYWORD", "STATUS"].map(col => (
                      <th key={col} style={{
                        textAlign: "left", padding: "6px 10px",
                        fontSize: "9px", fontWeight: 600, letterSpacing: "0.07em",
                        color: "#475569", textTransform: "uppercase",
                      }}>{col}</th>
                    ))}
                  </PinnedTableRow>
                </thead>
                <tbody>
                  {aiTopics.map((t, idx) => {
                    const catColors: Record<string, string[]> = {
                      prom: ["rgba(236,72,153,0.15)", "#f472b6", "rgba(236,72,153,0.25)"],
                      evening: ["rgba(139,92,246,0.15)", "#a78bfa", "rgba(139,92,246,0.25)"],
                      bridal: ["rgba(244,63,94,0.15)", "#fb7185", "rgba(244,63,94,0.25)"],
                      "wedding-guest": ["rgba(251,191,36,0.15)", "#fbbf24", "rgba(251,191,36,0.25)"],
                      formal: ["rgba(129,140,248,0.15)", "#818cf8", "rgba(129,140,248,0.25)"],
                      celebrity: ["rgba(52,211,153,0.15)", "#34d399", "rgba(52,211,153,0.25)"],
                      cocktail: ["rgba(168,85,247,0.15)", "#c084fc", "rgba(168,85,247,0.25)"],
                      party: ["rgba(251,146,60,0.15)", "#fb923c", "rgba(251,146,60,0.25)"],
                      homecoming: ["rgba(6,182,212,0.15)", "#22d3ee", "rgba(6,182,212,0.25)"],
                      occasion: ["rgba(148,163,184,0.15)", "rgb(var(--text-secondary))", "rgba(148,163,184,0.25)"],
                    };
                    const cc = catColors[t.category] || ["rgba(100,116,139,0.15)", "rgb(var(--text-secondary))", "rgba(100,116,139,0.25)"];
                    const isAccepted = t.status === "accepted";
                    const isWritten = t.status === "written";
                    const isRejected = t.status === "rejected";
                    return (
                      <PinnedTableRow columnKeys={BLOG_TOPIC_PIN_TABLES.aiTopics.columns.map(column => column.key)} order={aiTopicOrder} pinned={pinnedByTable.aiTopics || []} key={t.id ?? idx} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                        <td style={{ padding: "8px 10px", maxWidth: "300px" }}>
                          <div>
                            <div style={{ color: "#cbd5e1", fontWeight: 500, lineHeight: "1.4" }}>
                              {idx + 1}. {t.title}
                            </div>
                            {t.reason && (
                              <div style={{ fontSize: "9.5px", color: "rgb(var(--text-muted))", marginTop: "3px", lineHeight: "1.3" }}>
                                {t.reason}
                              </div>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                          <span style={{
                            fontSize: "9px", fontWeight: 600, padding: "2px 7px", borderRadius: "9999px",
                            background: cc[0], color: cc[1], border: `1px solid ${cc[2]}`, textTransform: "capitalize",
                          }}>
                            {t.category || "—"}
                          </span>
                        </td>
                        <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                          {t.trending_keyword ? (
                            <span style={{
                              fontSize: "9px", padding: "2px 7px", borderRadius: "9999px",
                              background: "rgba(251,191,36,0.1)", color: "#fbbf24", border: "1px solid rgba(251,191,36,0.2)",
                            }}>
                              {t.trending_keyword}
                            </span>
                          ) : <span style={{ color: "#475569" }}>—</span>}
                        </td>
                        <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                          <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                            {isWritten ? (
                              <span style={{ fontSize: "9px", fontWeight: 700, color: "#34d399" }}>Written</span>
                            ) : (
                              <>
                                <button onClick={() => onAiStatusChange(t.id!, isAccepted ? "pending" : "accepted")}
                                  style={{
                                    fontSize: "9px", padding: "2px 6px", borderRadius: "4px", border: "none",
                                    cursor: "pointer", fontWeight: 600,
                                    background: isAccepted ? "rgba(139,92,246,0.25)" : "rgba(100,116,139,0.15)",
                                    color: isAccepted ? "#a78bfa" : "rgb(var(--text-muted))",
                                  }}>
                                  {isAccepted ? "Accepted" : "Accept"}
                                </button>
                                <button onClick={() => onAiStatusChange(t.id!, "written")}
                                  style={{
                                    fontSize: "9px", padding: "2px 6px", borderRadius: "4px", border: "none",
                                    cursor: "pointer", fontWeight: 600,
                                    background: "rgba(100,116,139,0.15)", color: "rgb(var(--text-muted))",
                                  }}>
                                  Written
                                </button>
                                <button onClick={() => onAiStatusChange(t.id!, isRejected ? "pending" : "rejected")}
                                  style={{
                                    fontSize: "9px", padding: "2px 6px", borderRadius: "4px", border: "none",
                                    cursor: "pointer", fontWeight: 600, marginLeft: "auto",
                                    background: isRejected ? "rgba(239,68,68,0.2)" : "transparent",
                                    color: isRejected ? "#f87171" : "#475569",
                                  }}>
                                  {isRejected ? "Restore" : "Reject"}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </PinnedTableRow>
                    );
                  })}
                </tbody>
              </table></ColorableTable></AdjustableColumnsProvider>
            </div>
          ) : (<PageLoadingBoundary loading={loading && filtered.length === 0} error={Boolean(error)} compact skeleton={<PageSkeleton name="blog topics"><SkTable columns={[{ key: "topic", label: "TOPIC IDEA", kind: "text", width: "46%" }, { key: "url", label: "URL", kind: "link", width: "24%" }, { key: "source", label: "SOURCE", kind: "pill", width: "18%" }, { key: "date", label: "DATE", kind: "text", width: "12%" }]} rows={5} rowHeight={54} /></PageSkeleton>}>{loading && filtered.length === 0 ? null : filtered.length === 0 ? (
            <div style={{ textAlign: "center", padding: "20px 0", color: "rgb(var(--text-muted))" }}>
              <Globe size={22} style={{ margin: "0 auto 8px", opacity: 0.4 }} />
              <p style={{ fontSize: "11px" }}>No posts found in the last 4 days</p>
              <p style={{ fontSize: "10px", marginTop: "4px", color: "#475569" }}>Try refreshing or check back later</p>
            </div>
          ) : (
            <>
              {/* Source filter chips */}
              {sources.length > 2 && (
                <div style={{ display: "flex", gap: "6px", marginBottom: "10px", flexWrap: "wrap" }}>
                  {sources.map(src => {
                    const isActive = activeSource === src;
                    const color = src === "All" ? DEFAULT_COLOR : getSourceColor(src);
                    return (
                      <button
                        key={src}
                        onClick={() => setActiveSource(src)}
                        style={{
                          fontSize: "10px", padding: "3px 10px", borderRadius: "9999px",
                          fontWeight: isActive ? 600 : 400,
                          background: isActive ? color.bg : "transparent",
                          color: isActive ? color.text.replace("text-", "") : "rgb(var(--text-muted))",
                          border: `1px solid ${isActive ? color.border.replace("border-", "") : "rgba(100,116,139,0.2)"}`,
                          cursor: "pointer", transition: "all 0.15s",
                        }}
                      >
                        {src}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Post Table */}
              <div style={{ overflowX: "auto" }}>
                <AdjustableColumnsProvider scope="content.webTopics" columns={BLOG_TOPIC_PIN_TABLES.webTopics.columns.map(column => ({ ...column, width: column.key === "topic" ? 360 : column.key === "url" || column.key === "keyword" ? 260 : 160 }))} order={webTopicOrder} onOrderChange={setWebTopicOrder} locked={pinnedByTable.webTopics || []}><ColorableTable id="BlogTopicsSection-2"><table data-fixed-columns className="w-full min-w-[900px] border-separate border-spacing-0 text-[11px] table-fixed">
                  <colgroup>{[...(pinnedByTable.webTopics || []), ...webTopicOrder.filter(key => !(pinnedByTable.webTopics || []).includes(key))].map(key => <AdjustableCol key={key} columnKey={key} defaultWidth={key === "topic" ? 360 : key === "url" || key === "keyword" ? 260 : 160} />)}</colgroup>
                  <thead>
                    <PinnedTableRow columnKeys={BLOG_TOPIC_PIN_TABLES.webTopics.columns.map(column => column.key)} order={webTopicOrder} pinned={pinnedByTable.webTopics || []} style={{ borderBottom: "1px solid rgba(255,255,255,0.07)" }}>
                      {["TOPIC IDEA", "URL", "SOURCE", "DATE"].map(col => (
                        <th key={col} style={{
                          textAlign: "left", padding: "6px 10px",
                          fontSize: "9px", fontWeight: 600, letterSpacing: "0.07em",
                          color: "#475569", textTransform: "uppercase",
                        }}>{col}</th>
                      ))}
                      <th style={{ width: "20px" }} />
                    </PinnedTableRow>
                  </thead>
                  <tbody>
                    {filtered.map((post, idx) => {
                      const color = getSourceColor(post.source);
                      const dotColor = color.dot === "bg-pink-400" ? "#f472b6"
                        : color.dot === "bg-sky-400" ? "#38bdf8"
                          : color.dot === "bg-amber-400" ? "#fbbf24"
                            : color.dot === "bg-emerald-400" ? "#34d399"
                              : color.dot === "bg-rose-400" ? "#fb7185"
                                : color.dot === "bg-indigo-400" ? "#818cf8"
                                  : color.dot === "bg-teal-400" ? "#2dd4bf"
                                    : "#a78bfa";
                      const badgeBg = color.bg === "bg-pink-500/10" ? "#db2777"
                        : color.bg === "bg-sky-500/10" ? "#0284c7"
                          : color.bg === "bg-amber-500/10" ? "#d97706"
                            : color.bg === "bg-emerald-500/10" ? "#059669"
                              : color.bg === "bg-rose-500/10" ? "#e11d48"
                                : color.bg === "bg-indigo-500/10" ? "#4f46e5"
                                  : color.bg === "bg-teal-500/10" ? "#0d9488"
                                    : "#7c3aed";
                      return (
                        <PinnedTableRow columnKeys={BLOG_TOPIC_PIN_TABLES.webTopics.columns.map(column => column.key)} order={webTopicOrder} pinned={pinnedByTable.webTopics || []}
                          key={`${post.url}-${idx}`}
                          style={{
                            borderBottom: "1px solid rgba(255,255,255,0.04)",
                            cursor: "pointer",
                            transition: "background 0.12s",
                          }}
                          onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = "rgba(139,92,246,0.06)"}
                          onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = "transparent"}
                          onClick={() => window.open(post.url, "_blank", "noopener,noreferrer")}
                        >
                          {/* TOPIC IDEA */}
                          <td style={{ padding: "8px 10px", maxWidth: "280px" }}>
                            <div style={{ display: "flex", alignItems: "flex-start", gap: "7px" }}>
                              <div style={{
                                width: "6px", height: "6px", borderRadius: "50%", marginTop: "5px",
                                flexShrink: 0, background: dotColor,
                              }} />
                              <div>
                                <span className="text-dark-text font-medium text-xs leading-snug line-clamp-2 block">
                                  {post.ai_title || post.title}
                                </span>
                              </div>
                            </div>
                          </td>

                          {/* URL */}
                          <td style={{ padding: "8px 10px", maxWidth: "220px" }}>
                            <span className="block overflow-hidden text-ellipsis whitespace-nowrap text-[10px] font-semibold text-dark-accent">
                              {post.url}
                            </span>
                          </td>

                          {/* SOURCE */}
                          <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                            <span style={{
                              fontSize: "9px", fontWeight: 600,
                              padding: "2px 7px", borderRadius: "9999px",
                              background: badgeBg, color: "#ffffff",
                              border: `1px solid ${badgeBg}`,
                            }}>
                              {post.source}
                            </span>
                          </td>

                          {/* DATE */}
                          <td style={{ padding: "8px 10px", whiteSpace: "nowrap", color: "rgb(var(--text-muted))", fontSize: "10px" }}>
                            {post.published_date ? formatDate(post.published_date) : "—"}
                          </td>

                          {/* External icon */}
                          <td style={{ padding: "8px 6px", textAlign: "center" }}>
                            <ExternalLink size={10} style={{ color: "#475569" }} />
                          </td>
                        </PinnedTableRow>
                      );
                    })}
                  </tbody>
                </table></ColorableTable></AdjustableColumnsProvider>
              </div>
            </>
          )}</PageLoadingBoundary>)}
        </div>
      )}
    </div>
  );
}

// ── Main BlogTopicsSection ────────────────────────────────────────────────────

export default function BlogTopicsSection({ pinnedByTable, onPinTableChange }: BlogTopicPinProps = {}) {
  const [topics, setTopics] = useState<BlogTopicItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trendData, setTrendData] = useState<GenerateResult | null>(null);
  const [showAiTopics, setShowAiTopics] = useState(false);
  useEffect(() => { onPinTableChange?.(showAiTopics ? "aiTopics" : "webTopics"); }, [showAiTopics, onPinTableChange]);
  const [showTrends, setShowTrends] = useState(false);
  const [customWordsMode, setCustomWordsMode] = useState(() => localStorage.getItem("blog_topics_custom_mode") === "true");
  const [importedKeywords, setImportedKeywords] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("blog_topics_custom_keywords") || "[]"); }
    catch { return []; }
  });
  const [importedTrendQueries, setImportedTrendQueries] = useState<ImportedTrendQuery[]>(() => {
    try { return JSON.parse(localStorage.getItem("blog_topics_csv_trends") || "[]"); }
    catch { return []; }
  });
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Topics only appear after user clicks Generate — no initial load of old topics
  useEffect(() => { setLoading(false); }, []);

  function handleImportJson(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target?.result as string);
        let words: string[];
        if (Array.isArray(parsed)) {
          words = parsed;
        } else if (parsed?.keywords && Array.isArray(parsed.keywords)) {
          words = parsed.keywords;
        } else {
          throw new Error("JSON must be an array of strings or {keywords: [...]}");
        }
        setImportedKeywords(words);
        setCustomWordsMode(true);
        localStorage.setItem("blog_topics_custom_keywords", JSON.stringify(words));
        localStorage.setItem("blog_topics_custom_mode", "true");
      } catch (err: any) {
        setError("Invalid JSON file. Expected an array of strings or {keywords: [...]}.");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  }

  function handleImportCsv(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []).filter(file => file.name.toLowerCase().endsWith(".csv"));
    if (!files.length) return;
    Promise.all(files.map(file => file.text())).then(texts => {
      try {
        const merged = new Map<string, ImportedTrendQuery>();
        for (const text of texts) {
          for (const item of importTrendQueriesFromCsv(text)) {
            const key = item.query.toLowerCase();
            const existing = merged.get(key);
            if (!existing || item.increase > existing.increase) merged.set(key, item);
          }
        }
        const trends = Array.from(merged.values()).sort((a, b) => b.increase - a.increase);
        if (!trends.length) throw new Error("No trend rows found");
        setImportedTrendQueries(trends);
        setCustomWordsMode(true);
        localStorage.setItem("blog_topics_csv_trends", JSON.stringify(trends));
        localStorage.setItem("blog_topics_custom_mode", "true");
        setError(null);
      } catch (err: any) {
        setError("Invalid CSV. Expected search query and increase percentage columns.");
      }
    });
    e.target.value = "";
  }

  function getCustomKeywords() {
    return customWordsMode && importedTrendQueries.length === 0 && importedKeywords.length > 0 ? importedKeywords : undefined;
  }

  function getImportedTrends() {
    return customWordsMode && importedTrendQueries.length > 0 ? importedTrendQueries.slice(0, 25) : undefined;
  }

  function getTopicCount() {
    return getImportedTrends() || getCustomKeywords() ? 10 : 5;
  }

  async function generateTopics() {
    const trends = getImportedTrends();
    if (!trends || trends.length === 0) {
      setError("Import a Google Trends CSV first, then generate 10 topics.");
      return;
    }
    setGenerating(true);
    setError(null);
    try {
      const count = 10;
      const res = await api.generateBlogTopics(count, undefined, trends) as GenerateResult;
      setTrendData(res);
      setTopics(res.topics.slice(0, count));
      setShowAiTopics(true);
    } catch (e: any) {
      setError(e?.message || "Generation failed");
    } finally {
      setGenerating(false);
    }
  }

  async function topUpRejectedTopic(remainingTopics: BlogTopicItem[]) {
    const trends = getImportedTrends();
    if (!trends || trends.length === 0) return;
    const targetCount = 10;
    const visibleTopics = remainingTopics.filter(t => t.status !== "rejected");
    const missing = Math.max(0, targetCount - visibleTopics.length);
    if (!missing) return;

    setGenerating(true);
    setError(null);
    try {
      const res = await api.generateBlogTopics(missing, undefined, trends) as GenerateResult;
      setTrendData(res);
      setTopics([...visibleTopics, ...res.topics].slice(0, targetCount));
    } catch (e: any) {
      setError(e?.message || "Replacement topic generation failed");
      setTopics(visibleTopics);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <TrendingFromWebPanel
      pinnedByTable={pinnedByTable}
      customWordsMode={customWordsMode}
      importedKeywords={importedKeywords}
      importedTrendQueries={importedTrendQueries}
      generating={generating}
      fileInputRef={fileInputRef}
      showAiTopics={showAiTopics}
      hasAiTopics={topics.length > 0}
      aiTopics={topics}
      onImportJson={handleImportJson}
      onImportCsv={handleImportCsv}
      onGenerateTopics={generateTopics}
      onViewChange={setShowAiTopics}
      onAiStatusChange={(id, status) => {
        setTopics(prev => {
          const updated = prev.map(t => t.id === id ? { ...t, status } : t);
          api.updateBlogTopicStatus(id, status);
          if (status === "rejected") {
            const remaining = updated.filter(t => t.status !== "rejected");
            topUpRejectedTopic(remaining);
          }
          return updated;
        });
      }}
    >
      {error && (
        <div style={{
          display: "flex", alignItems: "center", gap: "6px",
          padding: "8px 10px", borderRadius: "8px", marginBottom: "10px",
          background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.2)",
          fontSize: "10px", color: "#fbbf24",
        }}>
          <AlertCircle size={11} style={{ flexShrink: 0 }} />
          {error}
        </div>
      )}
    </TrendingFromWebPanel>
  );
}
