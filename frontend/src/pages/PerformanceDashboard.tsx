import { PanelTitle } from "../components/products/PanelTitle";
import { SkChart, SkBlock, SkCardGrid } from "../components/ui/SkeletonPrimitives";
import PageSkeleton from "../components/ui/PageSkeleton";
import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import {
  Bot, Copy, X, CheckCircle2, Clock, Circle, PauseCircle,
  Users, RefreshCw, TrendingUp, AlertTriangle, Zap, Download, Share2, Mail, Send
} from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell, Legend, type TooltipProps } from "recharts";
import { marked } from "marked";
import { api } from "../lib/api";
import { PageLoadError } from "../components/ui/PageLoader";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import type { AIPerformanceReview, AdminUserOut, DepartmentOut, UserPerformanceOut, TeamAiReviewResponse } from "../types/workOrders";

const scoreColor = (score: number) => {
  if (score >= 70) return "text-green-400 bg-green-500";
  if (score >= 40) return "text-yellow-400 bg-yellow-500";
  return "text-red-400 bg-red-500";
};

const CustomTooltip = ({ active, payload, label }: TooltipProps<number, string>) => {
  if (!active || !payload?.length) return null;
  return (
    <div style={{
      background: "#1e293b", border: "1px solid #334155",
      borderRadius: "8px", padding: "10px 14px",
      boxShadow: "0 4px 16px rgba(0,0,0,0.3)"
    }}>
      <div style={{ color: "#f8fafc", fontSize: "13px", fontWeight: 600, marginBottom: 4 }}>{label}</div>
      {payload.map((entry, i) => (
        <div key={i} style={{ color: "#f8fafc", fontSize: "12px", lineHeight: "1.6" }}>
          {entry.name}: <span style={{ fontWeight: 700, color: "#ffffff" }}>{entry.value}</span>
        </div>
      ))}
    </div>
  );
};

const DAYS_OPTIONS = [
  { value: 1,  label: "Last 24h" },
  { value: 7,  label: "Last 7 days" },
  { value: 14, label: "Last 14 days" },
  { value: 30, label: "Last 30 days" },
  { value: 90, label: "Last 90 days" },
];

const CHART_COLORS = ["#22c55e", "#3b82f6", "#ef4444", "#f59e0b", "#8b5cf6", "#ec4899", "#14b8a6", "#f97316"];

function renderMarkdown(text: string): string {
  return marked.parse(text, { async: false }) as string;
}

function downloadText(content: string, filename: string) {
  const blob = new Blob([content], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function PerformanceDashboard({ compact }: { compact?: boolean }) {
  const [departments, setDepartments] = useState<DepartmentOut[]>([]);
  const [users, setUsers] = useState<AdminUserOut[]>([]);
  const [summary, setSummary] = useState<UserPerformanceOut[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const [userId, setUserId] = useState("");
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const [filtersLoading, setFiltersLoading] = useState(true);
  const [filtersError, setFiltersError] = useState("");

  // Individual review
  const [reviewUser, setReviewUser] = useState<UserPerformanceOut | null>(null);
  const [review, setReview] = useState<AIPerformanceReview | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [copyMsg, setCopyMsg] = useState("");
  const [pdfLoading, setPdfLoading] = useState(false);
  const reviewContentRef = useRef<HTMLDivElement>(null);

  // Team AI review
  const [showTeamReview, setShowTeamReview] = useState(false);
  const [teamAiData, setTeamAiData] = useState<TeamAiReviewResponse | null>(null);
  const [teamReviewLoading, setTeamReviewLoading] = useState(false);
  const [teamCopyMsg, setTeamCopyMsg] = useState("");

  // Email sending state
  const [sendingEmail, setSendingEmail] = useState<{ [key: number]: boolean }>({});
  const [emailMsg, setEmailMsg] = useState("");
  const [sendingAll, setSendingAll] = useState(false);
  const [sendingOwnerReport, setSendingOwnerReport] = useState(false);

  const filteredUsers = useMemo(() => {
    if (!departmentId) return users;
    return users.filter(user => user.department_id === Number(departmentId));
  }, [departmentId, users]);

  const visibleSummary = useMemo(() => {
    return summary.filter(row => {
      if (userId && row.user_id !== Number(userId)) return false;
      if (departmentId) {
        const user = users.find(u => u.id === row.user_id);
        if (user?.department_id !== Number(departmentId)) return false;
      }
      return true;
    });
  }, [departmentId, summary, userId, users]);

  const fetchFilters = useCallback(() => {
    setFiltersLoading(true);
    setFiltersError("");
    Promise.all([api.admin.departments.list(), api.admin.users.list()])
      .then(([departmentRows, userRows]) => {
        setDepartments(departmentRows);
        setUsers(userRows);
      })
      .catch(err => setFiltersError(err.message || "Failed to load filters"))
      .finally(() => setFiltersLoading(false));
  }, []);

  useEffect(() => {
    fetchFilters();
  }, [fetchFilters]);

  const fetchSummary = useCallback(() => {
    setLoading(true);
    setError("");
    api.admin.performance.summary(userId ? Number(userId) : undefined, days)
      .then(data => { setSummary(data); setHasLoaded(true); })
      .catch(err => setError(err.message || "Failed to load performance summary"))
      .finally(() => setLoading(false));
  }, [days, userId]);

  useEffect(() => {
    fetchSummary();
  }, [fetchSummary]);

  const loadError = [error, filtersError].filter(Boolean).join(" ");
  const retryLoad = () => {
    fetchFilters();
    fetchSummary();
  };

  const openReview = async (user: UserPerformanceOut) => {
    setReviewUser(user);
    setReview(null);
    setReviewError("");
    setReviewLoading(true);
    try {
      const result = await api.admin.performance.aiReview(user.user_id, days, true);
      setReview(result);
    } catch {
      setReviewError("AI review unavailable. Please check your OpenAI API key configuration.");
    } finally {
      setReviewLoading(false);
    }
  };

  const openTeamReview = async () => {
    if (visibleSummary.length === 0) return;
    setShowTeamReview(true);
    setTeamAiData(null);
    setTeamReviewLoading(true);
    try {
      const result = await api.admin.performance.teamAiReview(days, true);
      setTeamAiData(result);
    } catch {
      setTeamAiData(null);
    } finally {
      setTeamReviewLoading(false);
    }
  };

  const handleSendReport = async (user: UserPerformanceOut) => {
    if (!user.employee_email) {
      setEmailMsg(`${user.user_name} has no email on file`);
      setTimeout(() => setEmailMsg(""), 3000);
      return;
    }
    setSendingEmail(prev => ({ ...prev, [user.user_id]: true }));
    try {
      const reviewResult = await api.admin.performance.aiReview(user.user_id, days, true);
      await api.admin.performance.sendReport({
        user_id: user.user_id,
        days,
        review_text: reviewResult.ai_review,
        employee_email: user.employee_email,
        employee_name: user.user_name,
      });
      setEmailMsg(`Report sent to ${user.user_name} (${user.employee_email})`);
    } catch {
      setEmailMsg(`Failed to send report to ${user.user_name}`);
    } finally {
      setSendingEmail(prev => ({ ...prev, [user.user_id]: false }));
      setTimeout(() => setEmailMsg(""), 4000);
    }
  };

  const handleSendAllReports = async () => {
    setSendingAll(true);
    try {
      const result = await api.admin.performance.sendAllReports(days);
      setEmailMsg(`Sent: ${result.sent}, Failed: ${result.failed}, Skipped (no email): ${result.skipped}`);
    } catch {
      setEmailMsg("Failed to send some reports");
    } finally {
      setSendingAll(false);
      setTimeout(() => setEmailMsg(""), 5000);
    }
  };

  const dayLabel = DAYS_OPTIONS.find(d => d.value === days)?.label || `${days} days`;
  const deptName = departmentId ? (departments.find(d => d.id === Number(departmentId))?.name || "Filtered") : "All Departments";

  const handleCopyIndividual = async () => {
    if (!reviewUser || !review) return;
    const text = [
      `📊 PERFORMANCE REVIEW — ${reviewUser.user_name}`,
      `Period: ${dayLabel} | Department: ${reviewUser.department_name || "N/A"}`,
      `Generated: ${new Date().toLocaleString()}`,
      "",
      `Score: ${reviewUser.activity_score}/100`,
      `Assigned: ${reviewUser.tasks_assigned} | Completed: ${reviewUser.tasks_completed} (${reviewUser.completion_rate}%)`,
      `Overdue: ${reviewUser.tasks_overdue} | Avg Days: ${reviewUser.avg_completion_days} | Subtasks: ${reviewUser.subtasks_created}`,
      "",
      `── AI REVIEW ──`,
      review.ai_review,
    ].join("\n");
    await navigator.clipboard.writeText(text);
    setCopyMsg("Copied!"); setTimeout(() => setCopyMsg(""), 2000);
  };

  const handleDownloadIndividual = async () => {
    if (!reviewUser || !review || !reviewContentRef.current) return;
    setPdfLoading(true);
    try {
      const element = reviewContentRef.current;
      const html2pdf = (await import("html2pdf.js")).default;
      const opt = {
        margin: [0.5, 0.5, 0.5, 0.5] as [number, number, number, number],
        filename: `${reviewUser.user_name.replace(/\s+/g, "_")}_review_${days}d.pdf`,
        image: { type: "jpeg" as const, quality: 0.98 },
        html2canvas: { scale: 2, useCORS: true, backgroundColor: "#0f172a" },
        jsPDF: { unit: "in" as const, format: "letter" as const, orientation: "portrait" as const },
      };
      await html2pdf().set(opt).from(element).save();
    } catch {
      console.error("PDF generation failed");
    } finally {
      setPdfLoading(false);
    }
  };

  const handleRegenerateIndividual = async () => {
    if (!reviewUser) return;
    setReview(null);
    setReviewError("");
    setReviewLoading(true);
    try {
      const result = await api.admin.performance.aiReview(reviewUser.user_id, days, true);
      setReview(result);
    } catch {
      setReviewError("AI review unavailable. Please check your OpenAI API key configuration.");
    } finally {
      setReviewLoading(false);
    }
  };

  // Chart data
  const chartData = useMemo(() => {
    return [...visibleSummary]
      .sort((a, b) => b.activity_score - a.activity_score)
      .map(row => ({
        name: row.user_name.split(" ")[0],
        score: row.activity_score,
        completed: row.tasks_completed,
        overdue: row.tasks_overdue,
        inProgress: row.tasks_in_progress,
      }));
  }, [visibleSummary]);

  return (
    <div className={compact ? "" : "p-6 max-w-7xl"}>
      {!compact && (
        <div className="flex items-center gap-3 mb-6">
          <div>
            <PanelTitle className="text-2xl font-bold text-dark-text">Performance</PanelTitle>
            <p className="text-sm text-dark-text3">Employee activity across work orders</p>
          </div>
        </div>
      )}

      {/* Email status toast */}
      {emailMsg && (
        <div className="mb-4 rounded border border-indigo-500/40 bg-indigo-500/10 p-3 text-sm text-indigo-200 flex items-center gap-2">
          <Mail size={14} />
          {emailMsg}
        </div>
      )}

      {/* Filters bar */}
      <div className={`flex flex-wrap items-center gap-3 ${compact ? "mb-4" : "mb-6"}`}>
        <select
          value={departmentId}
          onChange={e => { setDepartmentId(e.target.value); setUserId(""); }}
          className="input-field py-2 text-sm"
        >
          <option value="">All departments</option>
          {departments.map(dept => <option key={dept.id} value={dept.id}>{dept.name}</option>)}
        </select>

        <select value={userId} onChange={e => setUserId(e.target.value)} className="input-field py-2 text-sm">
          <option value="">All users</option>
          {filteredUsers.map(user => <option key={user.id} value={user.id}>{user.username}</option>)}
        </select>

        <select
          value={days}
          onChange={e => setDays(Number(e.target.value))}
          className="input-field py-2 text-sm font-semibold"
        >
          {DAYS_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>

        {loading && <span role="status" className="text-xs text-dark-text3">Refreshing…</span>}

        {visibleSummary.length > 1 && !loading && (
          <button aria-busy={Boolean(teamReviewLoading)}
            onClick={openTeamReview}
            disabled={teamReviewLoading}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gradient-to-r from-indigo-500/15 to-purple-500/15 border border-indigo-500/30 text-indigo-400 hover:text-indigo-300 hover:border-indigo-500/50 transition-all text-sm font-medium disabled:opacity-50"
          >
            <Users size={14} />
            
            {Boolean(teamReviewLoading) ? "Generating…" : "AI Team Report"}
          </button>
        )}

        {visibleSummary.length > 1 && !loading && (
          <button aria-busy={Boolean(sendingAll)}
            onClick={handleSendAllReports}
            disabled={sendingAll}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 hover:text-emerald-300 hover:border-emerald-500/50 transition-all text-sm font-medium disabled:opacity-50"
            title="Send AI performance report to each employee's email"
          >
            <Send size={14} />
            
            {Boolean(sendingAll) ? "Sending…" : "Email All Reports"}
          </button>
        )}

        {/* {!loading && (
          <button
            onClick={async () => {
              setSendingOwnerReport(true);
              try {
                const r = await api.admin.performance.sendOwnerDailyReport();
                setEmailMsg(`Daily report sent to owner (${r.success ? "OK" : "Failed"})`);
              } catch {
                setEmailMsg("Failed to send daily report");
              } finally {
                setSendingOwnerReport(false);
                setTimeout(() => setEmailMsg(""), 4000);
              }
            }}
            disabled={sendingOwnerReport}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-400 hover:text-amber-300 hover:border-amber-500/50 transition-all text-sm font-medium disabled:opacity-50"
          >
            {sendingOwnerReport ? <RefreshCw size={14} /> : <Clock size={14} />}
            Send Daily to Owner
          </button>
        )} */}
      </div>

      {loadError && hasLoaded && <div role="alert" className="mb-4 flex items-center gap-3 rounded border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300">
        <span className="flex-1">{loadError}</span>
        <button type="button" onClick={retryLoad} disabled={loading || filtersLoading} className="btn-secondary text-xs disabled:opacity-50">Retry</button>
      </div>}

      <PageLoadingBoundary skeletonKey="performance" contentOnly loading={loading && !hasLoaded} error={!!loadError && !hasLoaded} name="Performance Dashboard" variant="cards" scope={compact ? "local" : "page"}>
      {loadError && !hasLoaded ? (
        <PageLoadError name="Performance Dashboard" message={loadError} onRetry={retryLoad} retrying={loading || filtersLoading} />
      ) : loading && !hasLoaded ? null : visibleSummary.length === 0 ? (
        <div className="h-64 flex flex-col items-center justify-center text-dark-text3 gap-2">
          <Zap size={32} className="opacity-30" />
          <p className="text-sm">No activity data for <strong className="text-dark-text2">{dayLabel}</strong></p>
          <p className="text-xs opacity-60">Try a longer time period or check employee assignments.</p>
        </div>
      ) : (
        <>
          {/* ── Chart Section ── */}
          {visibleSummary.length > 1 && (
            <div className="card mb-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <TrendingUp size={15} className="text-indigo-400" />
                  <h3 className="text-sm font-semibold text-dark-text">Team Performance Overview</h3>
                </div>
                <span className="text-[11px] text-dark-text3">{deptName} · {dayLabel}</span>
              </div>
              <div style={{ width: "100%", height: 280 }}>
                <ResponsiveContainer>
                  <BarChart data={chartData} margin={{ top: 10, right: 20, left: -10, bottom: 5 }}>
                    <XAxis dataKey="name" tick={{ fill: "rgb(var(--text-secondary))", fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis domain={[0, 100]} tick={{ fill: "rgb(var(--text-secondary))", fontSize: 11 }} axisLine={false} tickLine={false} />
                    <Tooltip content=<CustomTooltip /> />
                    <Legend
                      wrapperStyle={{ fontSize: "11px", color: "rgb(var(--text-secondary))" }}
                    />
                    <Bar dataKey="score" name="Score" radius={[6, 6, 0, 0]} maxBarSize={40}>
                      {chartData.map((_, i) => (
                        <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} fillOpacity={0.8} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* ── Employee Cards ── */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {visibleSummary.map(row => {
              const colors = scoreColor(row.activity_score);
              const scoreClass = colors.split(" ")[0];
              const barClass = colors.split(" ")[1];
              const width = `${Math.max(0, Math.min(100, row.activity_score))}%`;
              const isSending = sendingEmail[row.user_id];
              return (
                <div key={row.user_id} className="card">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="font-semibold text-dark-text">{row.user_name}</h2>
                      <span className="mt-1 inline-flex px-2 py-0.5 rounded bg-dark-bg3 text-[11px] text-dark-text3">{row.department_name || "No department"}</span>
                    </div>
                    <div className={`text-3xl font-bold ${scoreClass}`}>{row.activity_score}</div>
                  </div>
                  <div className="mt-4 h-1.5 rounded bg-dark-bg3 overflow-hidden">
                    <div className={`h-full ${barClass}`} style={{ width }} />
                  </div>
                  <div className="grid grid-cols-4 gap-1 mt-4 text-xs text-center">
                    <div><div className="text-dark-text3">Completed</div><div className="text-dark-text font-semibold">{row.tasks_completed}</div></div>
                    <div><div className="text-dark-text3">Overdue</div><div className={row.tasks_overdue > 0 ? "text-red-400 font-semibold" : "text-dark-text font-semibold"}>{row.tasks_overdue}</div></div>
                    <div><div className="text-dark-text3">Avg days</div><div className="text-dark-text font-semibold">{row.avg_completion_days}</div></div>
                    <div><div className="text-dark-text3">Subtasks</div><div className="text-dark-text font-semibold">{row.subtasks_created}</div></div>
                  </div>
                  <div className="flex gap-2 mt-4">
                    <button onClick={() => openReview(row)} className="btn-secondary flex-1 justify-center text-xs">
                      <Bot size={14} /> AI Review ({dayLabel})
                    </button>
                    <button aria-busy={Boolean(isSending)}
                      onClick={() => handleSendReport(row)}
                      disabled={isSending || !row.employee_email}
                      className={`btn-secondary px-3 justify-center text-xs disabled:opacity-40 ${Boolean(isSending) ? "!w-auto gap-1.5 px-2" : ""}`}
                      title={row.employee_email ? `Email report to ${row.employee_email}` : "No email on file"}
                    >
                      <Mail size={14} />
                    {Boolean(isSending) && <span className="text-[10px]">Sending…</span>}</button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
      </PageLoadingBoundary>

      {/* ── Individual AI Review Modal ── */}
      {reviewUser && (
        <div className="tdo-dialog-scrim fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-dark-card border border-dark-border rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl">
            <div className="p-4 border-b border-dark-border flex items-center justify-between bg-dark-bg2/50">
              <div>
                <h2 className="font-semibold text-dark-text">{reviewUser.user_name}</h2>
                <p className="text-xs text-dark-text3">{dayLabel} · {reviewUser.department_name || "No department"}</p>
              </div>
              <div className="flex items-center gap-2">
                <button aria-busy={Boolean(reviewLoading)}
                  onClick={handleRegenerateIndividual}
                  disabled={reviewLoading}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs bg-dark-bg3 hover:bg-dark-bg2 border border-dark-border text-dark-text2 hover:text-indigo-400 transition-colors disabled:opacity-50"
                >
                  <RefreshCw size={12} />
                  {(reviewLoading) ? "Generating…" : "Regenerate"}
                </button>
                <button
                  onClick={handleCopyIndividual}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs bg-dark-bg3 hover:bg-dark-bg2 border border-dark-border text-dark-text2 hover:text-indigo-400 transition-colors"
                >
                  <Copy size={12} />
                  {copyMsg || "Copy"}
                </button>
                <button aria-busy={Boolean(pdfLoading)}
                  onClick={handleDownloadIndividual}
                  disabled={pdfLoading}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs bg-dark-bg3 hover:bg-dark-bg2 border border-dark-border text-dark-text2 hover:text-indigo-400 transition-colors disabled:opacity-50"
                >
                  <Download size={12} />
                  {pdfLoading ? "PDF..." : "Download"}
                </button>
                <button onClick={() => setReviewUser(null)} className="text-dark-text3 hover:text-dark-text p-1">
                  <X size={18} />
                </button>
              </div>
            </div>
            <div className="p-4" ref={reviewContentRef}>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4 text-xs">
                <div className="bg-dark-bg rounded p-3"><div className="text-dark-text3">Score</div><div className="text-dark-text font-semibold text-lg">{reviewUser.activity_score}</div></div>
                <div className="bg-dark-bg rounded p-3"><div className="text-dark-text3">Assigned</div><div className="text-dark-text font-semibold text-lg">{reviewUser.tasks_assigned}</div></div>
                <div className="bg-dark-bg rounded p-3"><div className="text-dark-text3">Completed</div><div className="text-emerald-400 font-semibold text-lg">{reviewUser.tasks_completed}</div></div>
                <div className="bg-dark-bg rounded p-3"><div className="text-dark-text3">Rate</div><div className="text-dark-text font-semibold text-lg">{reviewUser.completion_rate}%</div></div>
                <div className="bg-dark-bg rounded p-3"><div className="text-dark-text3">Overdue</div><div className={`font-semibold text-lg ${reviewUser.tasks_overdue > 0 ? "text-red-400" : "text-dark-text"}`}>{reviewUser.tasks_overdue}</div></div>
                <div className="bg-dark-bg rounded p-3"><div className="text-dark-text3">Avg days</div><div className="text-dark-text font-semibold text-lg">{reviewUser.avg_completion_days}</div></div>
                <div className="bg-dark-bg rounded p-3"><div className="text-dark-text3">Subtasks</div><div className="text-dark-text font-semibold text-lg">{reviewUser.subtasks_created}</div></div>
              </div>

              {<PageLoadingBoundary loading={Boolean(reviewLoading)} compact skeleton={<PageSkeleton name="Employee review" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 rounded border border-dark-border p-4">{Array.from({ length: 8 }, (_, index) => <SkBlock key={index} width={index % 3 === 0 ? "65%" : "92%"} height={10} />)}</div></PageSkeleton>}>{null}</PageLoadingBoundary>}
              {reviewError && <div className="rounded border border-yellow-500/40 bg-yellow-500/10 p-3 text-sm text-yellow-100">{reviewError}</div>}
              {review && (
                <>
                  <div className="rounded border border-dark-border bg-dark-bg p-4 text-sm text-dark-text2 leading-relaxed" dangerouslySetInnerHTML={{ __html: renderMarkdown(review.ai_review) }} />
                  <div className="flex items-center justify-between mt-3">
                    <span className="text-[11px] text-dark-text3">Generated: {new Date(review.generated_at).toLocaleString()}</span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Team AI Review Modal (with AI review + charts) ── */}
      {showTeamReview && (
        <div className="tdo-dialog-scrim fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-dark-card border border-dark-border rounded-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto shadow-2xl">
            <div className="p-5 border-b border-dark-border flex items-center justify-between bg-gradient-to-r from-indigo-500/5 to-purple-500/5 sticky top-0 bg-dark-card z-10">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-500/15 flex items-center justify-center">
                  <Users size={17} className="text-indigo-400" />
                </div>
                <div>
                  <h2 className="font-bold text-dark-text">AI Team Performance Report</h2>
                  <p className="text-xs text-dark-text3">{deptName} · {dayLabel}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {teamAiData && (
                  <button
                    onClick={() => {
                      const text = [
                        `AI TEAM PERFORMANCE REPORT`,
                        `Department: ${deptName} | Period: ${dayLabel}`,
                        `Generated: ${new Date(teamAiData.generated_at).toLocaleString()}`,
                        "",
                        `── TEAM SUMMARY ──`,
                        `Total Assigned: ${teamAiData.team_summary.total_assigned}`,
                        `Total Completed: ${teamAiData.team_summary.total_completed}`,
                        `Total Overdue: ${teamAiData.team_summary.total_overdue}`,
                        `Average Score: ${teamAiData.team_summary.avg_score}/100`,
                        `Average Completion Rate: ${teamAiData.team_summary.avg_completion_rate}%`,
                        "",
                        `── AI TEAM REVIEW ──`,
                        teamAiData.team_review,
                        "",
                        `── INDIVIDUAL AI REVIEWS ──`,
                        ...teamAiData.employees.map(e =>
                          `\n${e.user_name} (${e.department_name || "N/A"}):\nScore: ${e.performance_data.activity_score}/100 | Completed: ${e.performance_data.tasks_completed}/${e.performance_data.tasks_assigned} | Overdue: ${e.performance_data.tasks_overdue} | Subtasks: ${e.performance_data.subtasks_created}\n${e.ai_review}`
                        ),
                      ].join("\n");
                      navigator.clipboard.writeText(text);
                      setTeamCopyMsg("Copied!"); setTimeout(() => setTeamCopyMsg(""), 2000);
                    }}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs bg-dark-bg3 hover:bg-dark-bg2 border border-dark-border text-dark-text2 hover:text-indigo-400 transition-colors"
                  >
                    <Copy size={12} />
                    {teamCopyMsg || "Copy"}
                  </button>
                )}
                <button onClick={() => setShowTeamReview(false)} className="text-dark-text3 hover:text-dark-text p-1 rounded-lg hover:bg-dark-bg3 transition-colors">
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* ── Stale cache banner ── */}
            {teamAiData?.is_stale && (
              <div className="mx-5 mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm text-amber-200">
                  <Clock size={14} />
                  <span>This report was generated <strong>{Math.round((Date.now() - new Date(teamAiData.generated_at).getTime()) / 3600000)} hours ago</strong>. New data may be available.</span>
                </div>
                <button
                  onClick={openTeamReview}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-amber-500/20 border border-amber-500/40 text-amber-300 hover:bg-amber-500/30 transition-colors font-medium"
                >
                  <RefreshCw size={12} />
                  Regenerate
                </button>
              </div>
            )}

            {<PageLoadingBoundary loading={Boolean(teamReviewLoading)} compact skeleton={<PageSkeleton name="Team reviews" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-6 p-5"><SkCardGrid count={4} columns={4} cardHeight={80} /><SkChart height={240} type="bar" /><div className="space-y-3 rounded-md border border-dark-border p-4"><SkBlock width="40%" height={14} /><SkBlock width="95%" height={10} /><SkBlock width="80%" height={10} /></div><SkCardGrid count={2} columns={1} cardHeight={180} /></div></PageSkeleton>}>{(teamReviewLoading) ? null : (teamAiData ? (
              <div className="p-5 space-y-6">
                {/* ── KPI Cards ── */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="bg-emerald-500/8 border border-emerald-500/20 rounded-xl p-3 text-center">
                    <div className="flex items-center justify-center gap-1 text-[10px] text-emerald-400/80 font-semibold uppercase tracking-wider mb-1"><CheckCircle2 size={10} /> Completed</div>
                    <div className="text-2xl font-bold text-emerald-400">{teamAiData.team_summary.total_completed}</div>
                  </div>
                  <div className="bg-blue-500/8 border border-blue-500/20 rounded-xl p-3 text-center">
                    <div className="flex items-center justify-center gap-1 text-[10px] text-blue-400/80 font-semibold uppercase tracking-wider mb-1"><Clock size={10} /> Assigned</div>
                    <div className="text-2xl font-bold text-blue-400">{teamAiData.team_summary.total_assigned}</div>
                  </div>
                  <div className={`${teamAiData.team_summary.total_overdue > 0 ? "bg-red-500/8 border-red-500/20" : "bg-dark-bg3 border-dark-border"} border rounded-xl p-3 text-center`}>
                    <div className={`flex items-center justify-center gap-1 text-[10px] font-semibold uppercase tracking-wider mb-1 ${teamAiData.team_summary.total_overdue > 0 ? "text-red-400/80" : "text-dark-text3"}`}>
                      <AlertTriangle size={10} /> Overdue
                    </div>
                    <div className={`text-2xl font-bold ${teamAiData.team_summary.total_overdue > 0 ? "text-red-400" : "text-dark-text"}`}>{teamAiData.team_summary.total_overdue}</div>
                  </div>
                  <div className="bg-indigo-500/8 border border-indigo-500/20 rounded-xl p-3 text-center">
                    <div className="flex items-center justify-center gap-1 text-[10px] text-indigo-400/80 font-semibold uppercase tracking-wider mb-1"><Zap size={10} /> Avg Score</div>
                    <div className={`text-2xl font-bold ${teamAiData.team_summary.avg_score >= 70 ? "text-emerald-400" : teamAiData.team_summary.avg_score >= 40 ? "text-yellow-400" : "text-red-400"}`}>
                      {teamAiData.team_summary.avg_score}
                    </div>
                  </div>
                </div>

                {/* ── Chart ── */}
                <div className="bg-dark-bg3 border border-dark-border rounded-xl p-4">
                  <div className="flex items-center gap-2 mb-3">
                    <TrendingUp size={13} className="text-indigo-400" />
                    <span className="text-xs font-semibold text-indigo-300 uppercase tracking-wider">Score Comparison</span>
                  </div>
                  <div style={{ width: "100%", height: 240 }}>
                    <ResponsiveContainer>
                      <BarChart data={chartData} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
                        <XAxis dataKey="name" tick={{ fill: "rgb(var(--text-secondary))", fontSize: 11 }} axisLine={false} tickLine={false} />
                        <YAxis domain={[0, 100]} tick={{ fill: "rgb(var(--text-secondary))", fontSize: 11 }} axisLine={false} tickLine={false} />
                        <Tooltip
                          contentStyle={{
                            background: "#1e293b", border: "1px solid #334155",
                            borderRadius: "8px", fontSize: "12px", color: "#e2e8f0"
                          }}
                        />
                        <Bar dataKey="score" name="Score" radius={[6, 6, 0, 0]} maxBarSize={36}>
                          {chartData.map((_, i) => (
                            <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} fillOpacity={0.8} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* ── AI Team Review ── */}
                <div className="bg-dark-bg3 border border-dark-border rounded-xl p-4">
                  <div className="flex items-center gap-2 mb-2">
                    <Bot size={13} className="text-indigo-400" />
                    <span className="text-xs font-semibold text-indigo-300 uppercase tracking-wider">AI Team Analysis</span>
                  </div>
                  <div className="text-sm text-dark-text2 leading-relaxed" dangerouslySetInnerHTML={{ __html: renderMarkdown(teamAiData.team_review) }} />
                </div>

                {/* ── Individual Breakdown with AI Reviews ── */}
                <div>
                  <div className="text-xs font-semibold text-dark-text3 uppercase tracking-wider mb-3">
                    Individual Performance — {teamAiData.employees.length} employee{teamAiData.employees.length !== 1 ? "s" : ""}
                  </div>
                  <div className="space-y-3">
                    {teamAiData.employees.map((emp, i) => {
                      const d = emp.performance_data;
                      const colors = scoreColor(d.activity_score);
                      const scoreClass = colors.split(" ")[0];
                      const barClass = colors.split(" ")[1];
                      return (
                        <details key={emp.user_id} className="bg-dark-bg3 border border-dark-border/50 rounded-lg overflow-hidden group">
                          <summary className="px-4 py-3 flex items-center gap-3 cursor-pointer hover:bg-dark-bg2 transition-colors">
                            <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 ${
                              i === 0 ? "bg-amber-500/20 text-amber-400"
                              : i === 1 ? "bg-gray-400/20 text-gray-300"
                              : i === 2 ? "bg-orange-700/20 text-orange-600"
                              : "bg-dark-bg2 text-dark-text3"
                            }`}>{i + 1}</div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between">
                                <span className="text-sm font-medium text-dark-text">{emp.user_name}</span>
                                <span className={`text-sm font-bold ${scoreClass}`}>{d.activity_score}</span>
                              </div>
                              <div className="h-1 bg-dark-bg2 rounded-full overflow-hidden mt-1.5">
                                <div className={`h-full ${barClass} rounded-full`} style={{ width: `${Math.min(100, d.activity_score)}%` }} />
                              </div>
                            </div>
                          </summary>
                          <div className="px-4 pb-4 pt-2 border-t border-dark-border/50">
                            <div className="grid grid-cols-4 gap-2 mb-3 text-xs text-center">
                              <div className="bg-dark-bg rounded p-2"><div className="text-dark-text3">Assigned</div><div className="text-dark-text font-semibold">{d.tasks_assigned}</div></div>
                              <div className="bg-dark-bg rounded p-2"><div className="text-dark-text3">Completed</div><div className="text-emerald-400 font-semibold">{d.tasks_completed}</div></div>
                              <div className="bg-dark-bg rounded p-2"><div className="text-dark-text3">Rate</div><div className="text-dark-text font-semibold">{d.completion_rate}%</div></div>
                              <div className="bg-dark-bg rounded p-2"><div className="text-dark-text3">Overdue</div><div className={d.tasks_overdue > 0 ? "text-red-400 font-semibold" : "text-dark-text font-semibold"}>{d.tasks_overdue}</div></div>
                              <div className="bg-dark-bg rounded p-2"><div className="text-dark-text3">Avg days</div><div className="text-dark-text font-semibold">{d.avg_completion_days}</div></div>
                              <div className="bg-dark-bg rounded p-2"><div className="text-dark-text3">Subtasks</div><div className="text-dark-text font-semibold">{d.subtasks_created}</div></div>
                              <div className="bg-dark-bg rounded p-2 flex items-center justify-center col-span-2">
                                {emp.performance_data.employee_email ? (
                                  <button aria-busy={Boolean(sendingEmail[emp.user_id])}
                                    onClick={() => handleSendReport(emp.performance_data)}
                                    disabled={sendingEmail[emp.user_id]}
                                    className="w-full flex items-center justify-center gap-1 text-emerald-400 hover:text-emerald-300 text-xs disabled:opacity-50"
                                  >
                                    <Mail size={10} />
                                    {sendingEmail[emp.user_id] ? "Sending..." : "Email"}
                                  </button>
                                ) : (
                                  <span className="text-dark-text3 text-[10px]">No email</span>
                                )}
                              </div>
                            </div>
                            <div className="text-xs text-dark-text2 leading-relaxed bg-dark-bg rounded p-3" dangerouslySetInnerHTML={{ __html: renderMarkdown(emp.ai_review) }} />
                          </div>
                        </details>
                      );
                    })}
                  </div>
                </div>

                {/* ── Send All Reports button ── */}
                <div className="flex justify-end border-t border-dark-border/50 pt-4">
                  <button aria-busy={Boolean(sendingAll)}
                    onClick={handleSendAllReports}
                    disabled={sendingAll}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 hover:text-emerald-300 hover:border-emerald-500/50 transition-all text-sm font-medium disabled:opacity-50"
                  >
                    <Send size={14} />
                    {sendingAll ? "Sending..." : "Send Individual Reports to All Employees"}
                  </button>
                </div>

                <div className="text-[10px] text-dark-text3 text-right border-t border-dark-border/50 pt-3">
                  Generated: {new Date(teamAiData.generated_at).toLocaleString()}
                </div>
              </div>
            ) : (
              <div className="py-20 text-center">
                <AlertTriangle size={24} className="text-yellow-400 mx-auto mb-3" />
                <p className="text-sm text-dark-text3">Failed to generate AI team review.</p>
                <button onClick={openTeamReview} className="btn-secondary mt-4 text-sm">Retry</button>
              </div>
            ))}</PageLoadingBoundary>}
          </div>
        </div>
      )}
    </div>
  );
}
