import ColorableTable from "../table/ColorableTable";
import { PageOverlay } from "../ui/PageOverlay";
import { useState, useMemo } from "react";
import {
  X, Search, ChevronUp, ChevronDown,
  Lightbulb, HelpCircle, Package, Store, BarChart3
} from "lucide-react";
import { api } from "../../lib/api";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip as RechartsTooltip,
  ResponsiveContainer, CartesianGrid, Legend, LabelList
} from "recharts";

interface Props {
  auditType: string;
  label: string;
  result: any;
  previous?: any;
  onClose: () => void;
  onAskAI?: (prompt: string) => void;
}

function formatNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

const STORE_LABELS: Record<string, string> = { tdo: "TDO", wdo: "WDO", kos: "KOS", im: "IM" };
const STORE_COLORS: Record<string, string> = {
  tdo: "bg-violet-500/15 text-violet-300",
  wdo: "bg-emerald-500/15 text-emerald-300",
  kos: "bg-amber-500/15 text-amber-300",
  im: "bg-sky-500/15 text-sky-300",
};

const AUDIT_LABELS: Record<string, string> = {
  inventory_sales: "Inventory vs Sales",
  sku_coverage: "SKU Coverage",
  price_anomalies: "Price Anomalies",
  tagging: "Tagging",
};

export default function ListingAuditDrawer({ auditType, label, result, previous, onClose, onAskAI }: Props) {
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<string>("total_styles");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [explainingAction, setExplainingAction] = useState<number | null>(null);
  const [explainText, setExplainText] = useState("");
  const [explainLoading, setExplainLoading] = useState(false);

  const items: any[] = result?.flagged_items || [];
  const summary = result?.summary || result?.ai_analysis || {};
  const impactMetrics = result?.impact_metrics || {};
  const vendorRank: any[] = result?.vendor_ranking || [];
  const windowDays = result?.window_days ?? 180;
  const windowLabel = windowDays <= 1 ? "24h" : windowDays <= 7 ? "7d" : windowDays <= 30 ? "30d" : windowDays <= 90 ? "90d" : "180d";
  const windowSalesKey = windowDays <= 1 ? "total_sold_24h" : windowDays <= 7 ? "total_sold_7d" : windowDays <= 30 ? "total_sold_30d" : windowDays <= 90 ? "total_sold_90d" : "total_sold_180d";
  const vendorData: Record<string, any> = result?.local?.vendor_data || {};

  // ── KPI cards per audit type ──
  const kpiCards = useMemo(() => {
    const cards: { label: string; value: string; sub?: string; color: string }[] = [];

    if (auditType === "inventory_sales") {
      if (impactMetrics.total_vendors_analysed)
        cards.push({ label: "Vendors Analysed", value: String(impactMetrics.total_vendors_analysed), color: "text-dark-text" });
      if (impactMetrics.vendors_with_dead_stock)
        cards.push({ label: "Dead Stock Vendors", value: String(impactMetrics.vendors_with_dead_stock), sub: `${impactMetrics.total_dead_stock_styles} styles`, color: "text-red-400" });
      if (impactMetrics.vendors_with_no_sales)
        cards.push({ label: `No Sales (${windowLabel})`, value: String(impactMetrics.vendors_with_no_sales), sub: "have inventory", color: "text-orange-400" });
      if (impactMetrics.vendors_with_high_returns)
        cards.push({ label: "High Returns", value: String(impactMetrics.vendors_with_high_returns), color: "text-amber-400" });
      if (impactMetrics.total_inventory)
        cards.push({ label: "Total Inventory", value: formatNum(impactMetrics.total_inventory), color: "text-indigo-400" });

    } else if (auditType === "sku_coverage") {
      if (impactMetrics.total_vendors_analysed)
        cards.push({ label: "Total Vendors", value: String(impactMetrics.total_vendors_analysed), color: "text-dark-text" });
      if (impactMetrics.vendors_with_coverage_gaps)
        cards.push({ label: "Products with Issues", value: String(impactMetrics.vendors_with_coverage_gaps), color: "text-red-400" });
      const tdo = impactMetrics.tdo_vendor || {};
      if (tdo.total)
        cards.push({ label: "TDO Vendor Products", value: String(tdo.total), sub: `${tdo.on_tdo || 0} on TDO · ${tdo.on_wdo || 0} on WDO · ${tdo.on_kos || 0} on KOS · ${tdo.on_im || 0} on IM`, color: "text-indigo-400" });
      const dt = impactMetrics.store_desc_ok || {};
      const st = impactMetrics.store_totals || {};
      if (st.wdo)
        cards.push({ label: "WDO w/ Description", value: `${dt.wdo || 0}/${st.wdo}`, color: "text-emerald-400" });
      if (st.kos)
        cards.push({ label: "KOS w/ Description", value: `${dt.kos || 0}/${st.kos}`, color: "text-emerald-400" });

    } else if (auditType === "price_anomalies") {
      if (impactMetrics.revenue_at_risk)
        cards.push({ label: "Revenue at Risk", value: `$${formatNum(impactMetrics.revenue_at_risk)}`, color: "text-red-400" });
      if (impactMetrics.data_error_products)
        cards.push({ label: "Data Errors", value: String(impactMetrics.data_error_products), sub: ">200% diff", color: "text-red-400" });
      if (impactMetrics.inconsistency_products)
        cards.push({ label: "Price Inconsistencies", value: String(impactMetrics.inconsistency_products), sub: "10–200% diff", color: "text-amber-400" });

    } else if (auditType === "tagging") {
      if (impactMetrics.total_vendors_analysed)
        cards.push({ label: "Vendors Analysed", value: String(impactMetrics.total_vendors_analysed), color: "text-dark-text" });
      if (impactMetrics.vendors_with_tagging_issues)
        cards.push({ label: "Have Tag Issues", value: String(impactMetrics.vendors_with_tagging_issues), color: "text-orange-400" });
      if (impactMetrics.total_untagged_styles)
        cards.push({ label: "No Tags", value: formatNum(impactMetrics.total_untagged_styles), sub: "styles", color: "text-red-400" });
      if (impactMetrics.total_under_tagged_styles)
        cards.push({ label: "Under-Tagged", value: formatNum(impactMetrics.total_under_tagged_styles), sub: "1–2 tags only", color: "text-amber-400" });
    }

    return cards;
  }, [auditType, impactMetrics]);

  // ── AI summary bullets ──
  const aiBullets = useMemo(() => {
    const bullets: string[] = [];
    if (summary?.vendor_patterns?.length) {
      for (const vp of summary.vendor_patterns.slice(0, 3)) {
        const name = vp.vendor || "";
        const sug = vp.suggestion || vp.action || vp.issue || "";
        bullets.push(`${name}: ${sug}`);
      }
    }
    if (summary?.store_patterns?.length && bullets.length < 3) {
      for (const sp of summary.store_patterns.slice(0, 2)) {
        if (bullets.length >= 3) break;
        bullets.push(`${sp.store?.toUpperCase()}: ${sp.suggestion || sp.gap_type || ""}`);
      }
    }
    if (summary?.vendor_opportunities?.length && bullets.length < 3) {
      for (const vo of summary.vendor_opportunities.slice(0, 2)) {
        if (bullets.length >= 3) break;
        bullets.push(`${vo.vendor}: ${vo.suggestion || ""}`);
      }
    }
    return bullets.slice(0, 4);
  }, [summary]);

  // ── Recommendations ──
  const sortedRecs = useMemo(() => {
    const recs = summary?.recommendations || [];
    return [...recs];
  }, [summary]);

  // ── Explain action ──
  async function handleExplain(action: string, idx: number) {
    setExplainingAction(idx);
    setExplainLoading(true);
    setExplainText("");
    try {
      const q = `In the ${AUDIT_LABELS[auditType] || auditType} audit, explain: "${action}". Keep it to 2-3 sentences.`;
      const data = await api.askAuditCopilot(q, windowDays);
      setExplainText(data.answer);
    } catch {
      setExplainText("Could not load explanation.");
    } finally {
      setExplainLoading(false);
    }
  }

  // ── Filtered + sorted list ──
  const filtered = useMemo(() => {
    let list = [...items];
    if (search) {
      const q = search.toLowerCase();
      list = list.filter((i: any) =>
        (i.vendor || "").toLowerCase().includes(q) ||
        (i.style || "").toLowerCase().includes(q)
      );
    }
    list.sort((a: any, b: any) => {
      const av = a[sortKey] ?? 0;
      const bv = b[sortKey] ?? 0;
      if (typeof av === "string") return sortDir === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
      return sortDir === "asc" ? av - bv : bv - av;
    });
    return list;
  }, [items, search, sortKey, sortDir]);

  function toggleSort(key: string) {
    if (sortKey === key) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortKey(key); setSortDir("desc"); }
  }

  function SortHeader({ k, lbl }: { k: string; lbl: string }) {
    const active = sortKey === k;
    return (
      <th
        className={`py-2.5 px-2 text-left text-[10px] font-semibold cursor-pointer select-none whitespace-nowrap ${active ? "text-indigo-400" : "text-dark-text3"}`}
        onClick={() => toggleSort(k)}
      >
        <div className="flex items-center gap-1">
          {lbl}
          {active && (sortDir === "asc" ? <ChevronUp size={10} /> : <ChevronDown size={10} />)}
        </div>
      </th>
    );
  }

  // ── Row renderer per audit type ──
  function renderRow(item: any, i: number) {
    if (auditType === "sku_coverage") {
      const issuesList = item.issues_list || (item.issue ? item.issue.split(" | ") : []);
      return (
        <tr key={i} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
          <td className="py-2 px-2 font-semibold text-dark-text">{item.vendor}</td>
          <td className="py-2 px-2 text-dark-text2 font-mono">{item.style}</td>
          <td className="py-2 px-2">
            <div className="flex flex-wrap gap-1">
              {issuesList.map((iss: string, j: number) => (
                <span key={j} className={`px-1.5 py-0.5 rounded text-[9px] font-medium ${
                  iss.toLowerCase().includes("missing") || iss.toLowerCase().includes("no")
                    ? "bg-red-500/10 text-red-300"
                    : "bg-amber-500/10 text-amber-300"
                }`}>
                  {iss}
                </span>
              ))}
            </div>
          </td>
          <td className="py-2 px-2 text-dark-text3">{(item.units_sold_window || 0).toLocaleString()}</td>
          <td className="py-2 px-2 text-center">
            <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold ${
              item.severity === "high"
                ? "bg-red-500/15 text-red-400"
                : "bg-amber-500/15 text-amber-400"
            }`}>
              {item.severity}
            </span>
          </td>
        </tr>
      );
    }

    if (auditType === "inventory_sales") {
      return (
        <tr key={i} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
          <td className="py-2 px-2 font-semibold text-dark-text">{item.vendor}</td>
          <td className="py-2 px-2 text-dark-text3">{(item.total_styles || 0).toLocaleString()}</td>
          <td className="py-2 px-2 text-dark-text3">{(item.total_inventory || 0).toLocaleString()}</td>
          <td className="py-2 px-2 text-dark-text3">{(vendorData[item.vendor]?.[windowSalesKey] || 0).toLocaleString()}</td>
          <td className="py-2 px-2">
            <div className="flex flex-col gap-0.5">
              {(item.issues || []).map((iss: string, j: number) => (
                <span key={j} className="text-[10px] text-amber-300">{iss}</span>
              ))}
            </div>
          </td>
        </tr>
      );
    }

    if (auditType === "tagging") {
      return (
        <tr key={i} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
          <td className="py-2 px-2 font-semibold text-dark-text">{item.vendor}</td>
          <td className="py-2 px-2 text-dark-text3">{(item.total_styles || 0).toLocaleString()}</td>
          <td className="py-2 px-2 text-red-400 font-semibold">{(item.untagged_count || 0).toLocaleString()}</td>
          <td className="py-2 px-2 text-amber-400">{(item.under_tagged_count || 0).toLocaleString()}</td>
          <td className="py-2 px-2 text-dark-text3">{(item.units_sold_window || 0).toLocaleString()}</td>
        </tr>
      );
    }

    // price_anomalies — product-level
    return (
      <tr key={i} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
        <td className="py-2 px-2 font-semibold text-dark-text whitespace-nowrap">{item.style}</td>
        <td className="py-2 px-2 text-dark-text3">{item.vendor}</td>
        <td className="py-2 px-2">
          <div className="flex flex-wrap gap-1">
            {Object.entries(item.prices || {}).map(([s, p]: any) => (
              <span key={s} className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${STORE_COLORS[s] || "bg-dark-bg3 text-dark-text3"}`}>
                {STORE_LABELS[s]}: ${p}
              </span>
            ))}
          </div>
        </td>
        <td className="py-2 px-2">
          <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${item.likely_data_error ? "bg-red-500/15 text-red-400" : "bg-amber-500/15 text-amber-400"}`}>
            {item.likely_data_error ? "Data Error" : `${item.max_diff_pct}% diff`}
          </span>
        </td>
        <td className="py-2 px-2 text-dark-text3">{(item.units_sold_window || 0).toLocaleString()}</td>
      </tr>
    );
  }

  function renderHeaders() {
    const soldLbl = `Sold ${windowLabel}`;
    if (auditType === "sku_coverage") return (
      <tr className="border-b-2 border-dark-border bg-dark-bg2">
        <SortHeader k="vendor" lbl="Vendor" />
        <th className="py-2.5 px-2 text-left text-[10px] font-semibold text-dark-text3">Style</th>
        <th className="py-2.5 px-2 text-left text-[10px] font-semibold text-dark-text3">Issues</th>
        <SortHeader k="units_sold_window" lbl={soldLbl} />
        <th className="py-2.5 px-2 text-left text-[10px] font-semibold text-dark-text3">Severity</th>
      </tr>
    );
    if (auditType === "inventory_sales") return (
      <tr className="border-b-2 border-dark-border bg-dark-bg2">
        <SortHeader k="vendor" lbl="Vendor" />
        <SortHeader k="total_styles" lbl="Styles" />
        <SortHeader k="total_inventory" lbl="Inventory" />
        <SortHeader k="units_sold_window" lbl={soldLbl} />
        <th className="py-2.5 px-2 text-left text-[10px] font-semibold text-dark-text3">Issues Found</th>
      </tr>
    );
    if (auditType === "tagging") return (
      <tr className="border-b border-dark-border/50 bg-dark-bg3 h-10">
        <SortHeader k="vendor" lbl="Vendor" />
        <SortHeader k="total_styles" lbl="Total Styles" />
        <SortHeader k="untagged_count" lbl="No Tags" />
        <SortHeader k="under_tagged_count" lbl="Under-Tagged" />
        <SortHeader k="units_sold_window" lbl={soldLbl} />
      </tr>
    );
    return (
      <tr className="border-b-2 border-dark-border bg-dark-bg2">
        <SortHeader k="style" lbl="Style" />
        <SortHeader k="vendor" lbl="Vendor" />
        <th className="py-2.5 px-2 text-left text-[10px] font-semibold text-dark-text3">Prices by Store</th>
        <SortHeader k="max_diff_pct" lbl="Diff" />
        <SortHeader k="units_sold_window" lbl={soldLbl} />
      </tr>
    );
  }

  return (
    <PageOverlay><div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-[80vw] max-w-5xl h-full bg-dark-bg border-l border-dark-border overflow-y-auto">
        {/* Header */}
        <div className="sticky top-0 bg-dark-bg border-b border-dark-border px-5 py-3 flex items-center justify-between z-10">
          <div className="flex items-center gap-3">
            <Package size={16} className="text-indigo-400" />
            <h2 className="text-sm font-bold text-dark-text">{AUDIT_LABELS[auditType] || label}</h2>
            <span className="text-[11px] text-dark-text3">
              {items.length.toLocaleString()} vendors with issues
            </span>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-dark-bg3 text-dark-text3 hover:text-dark-text transition-colors">
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* KPI Cards */}
          {kpiCards.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
              {kpiCards.map((c, i) => (
                <div key={i} className="card py-2.5 px-3 flex flex-col gap-0.5 min-w-0">
                  <span className="text-[9px] text-dark-text3 uppercase tracking-wider">{c.label}</span>
                  <span className={`text-sm font-bold ${c.color} truncate`}>{c.value}</span>
                  {c.sub && <span className="text-[9px] text-dark-text3">{c.sub}</span>}
                </div>
              ))}
            </div>
          )}

          {/* Ask AI */}
          {onAskAI && (
            <div className="card border border-indigo-500/20 bg-indigo-500/5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-[11px] font-semibold text-dark-text">Ask AI About This Audit</h3>
                  <p className="text-[10px] text-dark-text3 mt-0.5">Get instant vendor-level analysis and recommendations</p>
                </div>
                <button
                  onClick={() => {
                    const topVendors = vendorRank.slice(0, 5).map((v: any) => v.vendor).join(", ");
                    const prompt = `Analyze the ${AUDIT_LABELS[auditType] || label} audit.\nVendors with issues: ${items.length}\nTop vendors: ${topVendors || "N/A"}\nWhat should I fix first?`;
                    onAskAI(prompt);
                    onClose();
                  }}
                  className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-[10px] font-semibold hover:bg-indigo-500 transition-colors"
                >
                  <HelpCircle size={11} />
                  Ask AI
                </button>
              </div>
            </div>
          )}

          {/* AI Summary */}
          {(summary?.headline || aiBullets.length > 0) && (
            <div className="card">
              <h3 className="text-[11px] font-semibold mb-2 flex items-center gap-1.5 text-dark-text">
                <HelpCircle size={12} className="text-indigo-400" />
                AI Summary
              </h3>
              {summary?.headline && (
                <p className="text-[11px] text-dark-text font-medium mb-2">{summary.headline}</p>
              )}
              {aiBullets.length > 0 && (
                <ul className="space-y-1">
                  {aiBullets.map((b, i) => (
                    <li key={i} className="text-[11px] text-dark-text2 flex items-start gap-2">
                      <span className="text-indigo-400 mt-0.5 shrink-0">•</span>
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Recommendations */}
          {sortedRecs.length > 0 && (
            <div className="card">
              <h3 className="text-[11px] font-semibold mb-2 flex items-center gap-1.5 text-dark-text">
                <Lightbulb size={12} className="text-amber-400" />
                Recommended Actions
              </h3>
              <div className="space-y-2">
                {sortedRecs.map((r: any, i: number) => {
                  const isExplaining = explainingAction === i && explainLoading;
                  const isShowing = explainingAction === i && !explainLoading && explainText;
                  return (
                    <div key={i} className="border border-dark-border rounded-lg p-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0">
                          <span className={`shrink-0 w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-bold mt-0.5 ${
                            r.priority === "high" ? "bg-red-500/15 text-red-400" :
                            r.priority === "medium" ? "bg-amber-500/15 text-amber-400" :
                            "bg-dark-bg3 text-dark-text3"
                          }`}>
                            {i + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="text-[11px] text-dark-text font-medium">{r.action}</div>
                            {r.expected_impact && (
                              <div className="text-[10px] text-emerald-400 mt-0.5">{r.expected_impact}</div>
                            )}
                          </div>
                        </div>
                        <button
                          onClick={() => handleExplain(r.action, i)}
                          className="shrink-0 flex items-center gap-1 text-[10px] text-dark-text3 hover:text-indigo-400 transition-colors"
                        >
                          <HelpCircle size={10} />
                          {isExplaining ? "..." : "Explain"}
                        </button>
                      </div>
                      {isShowing && (
                        <div className="mt-2 pt-2 border-t border-dark-border text-[10px] text-dark-text2 leading-relaxed">
                          {explainText}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Charts Section */}
          <div className="card">
            <h3 className="text-[11px] font-semibold mb-3 flex items-center gap-1.5 text-dark-text">
              <BarChart3 size={12} className="text-indigo-400" />
              Audit Analytics
            </h3>
            
            {auditType === "inventory_sales" && (
              <div className="space-y-2">
                <div className="text-[10px] text-dark-text3 text-center mb-1">Top Vendors: Inventory vs Sales ({windowLabel})</div>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={items.slice(0, 10).map((i: any) => ({
                    name: i.vendor.length > 12 ? i.vendor.slice(0, 10) + "…" : i.vendor,
                    inventory: i.total_inventory || 0,
                    sold: vendorData[i.vendor]?.[windowSalesKey] || 0,
                    fullName: i.vendor
                  }))} margin={{ left: 0, right: 0, top: 10, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" vertical={false} />
                    <XAxis dataKey="name" tick={{ fill: "rgb(var(--chart-axis))", fontSize: 9 }} angle={-45} textAnchor="end" />
                    <YAxis yAxisId="left" tick={{ fill: "rgb(var(--chart-axis))", fontSize: 9 }} />
                    <YAxis yAxisId="right" orientation="right" tick={{ fill: "rgb(var(--chart-axis))", fontSize: 9 }} />
                    <RechartsTooltip 
                      contentStyle={{ backgroundColor: "rgb(var(--chart-tooltip))", borderColor: "rgb(var(--chart-grid))", borderRadius: "8px", fontSize: "11px" }}
                      itemStyle={{ fontWeight: 500 }}
                    />
                    <Legend wrapperStyle={{ fontSize: "10px" }} />
                    <Bar yAxisId="left" dataKey="inventory" name="Inventory" fill="#8b5cf6" radius={[2, 2, 0, 0]} />
                    <Bar yAxisId="right" dataKey="sold" name={`Sales (${windowLabel})`} fill="#34d399" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}

            {auditType === "sku_coverage" && (
              <div className="space-y-2">
                <div className="text-[10px] text-dark-text3 text-center mb-1">Products Missing Descriptions per Store</div>
                <ResponsiveContainer width="100%" height={200}>
                  <BarChart data={[
                    { name: 'TDO', missing: impactMetrics.total_styles_missing_from_tdo || 0, fill: "#8b5cf6" },
                    { name: 'WDO', missing: impactMetrics.total_styles_missing_from_wdo || 0, fill: "#34d399" },
                    { name: 'KOS', missing: impactMetrics.total_styles_missing_from_kos || 0, fill: "#f59e0b" },
                    { name: 'IM', missing: impactMetrics.total_styles_missing_from_im || 0, fill: "#38bdf8" },
                  ]} margin={{ left: 0, right: 0, top: 10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" vertical={false} />
                    <XAxis dataKey="name" tick={{ fill: "rgb(var(--chart-axis))", fontSize: 10, fontWeight: 600 }} />
                    <YAxis tick={{ fill: "rgb(var(--chart-axis))", fontSize: 9 }} />
                    <RechartsTooltip 
                      cursor={{fill: "rgb(var(--chart-grid))", opacity: 0.4}}
                      contentStyle={{ backgroundColor: "rgb(var(--chart-tooltip))", borderColor: "rgb(var(--chart-grid))", borderRadius: "8px", fontSize: "11px" }}
                    />
                    <Bar dataKey="missing" name="Missing Descriptions" radius={[4, 4, 0, 0]}>
                      <LabelList dataKey="missing" position="top" style={{ fill: "rgb(var(--text-secondary))", fontSize: 9 }} />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}

            {auditType === "tagging" && (
              <div className="space-y-2">
                <div className="text-[10px] text-dark-text3 text-center mb-1">Top Vendors by Tagging Issues</div>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={items.slice(0, 10).map((i: any) => ({
                    name: i.vendor.length > 12 ? i.vendor.slice(0, 10) + "…" : i.vendor,
                    untagged: i.untagged_count || 0,
                    underTagged: i.under_tagged_count || 0,
                    fullName: i.vendor
                  }))} margin={{ left: 0, right: 0, top: 10, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" vertical={false} />
                    <XAxis dataKey="name" tick={{ fill: "rgb(var(--chart-axis))", fontSize: 9 }} angle={-45} textAnchor="end" />
                    <YAxis tick={{ fill: "rgb(var(--chart-axis))", fontSize: 9 }} />
                    <RechartsTooltip 
                      contentStyle={{ backgroundColor: "rgb(var(--chart-tooltip))", borderColor: "rgb(var(--chart-grid))", borderRadius: "8px", fontSize: "11px" }}
                      itemStyle={{ fontWeight: 500 }}
                    />
                    <Legend wrapperStyle={{ fontSize: "10px" }} />
                    <Bar dataKey="untagged" name="Untagged Styles" stackId="a" fill="#ef4444" radius={[0, 0, 0, 0]} />
                    <Bar dataKey="underTagged" name="Under-Tagged (1-2)" stackId="a" fill="#f59e0b" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
            
            {auditType === "price_anomalies" && (
              <div className="text-[10px] text-dark-text3 text-center py-6 italic">
                Analytics chart not available for price anomalies.
              </div>
            )}
          </div>

          {/* Store Coverage Overview (SKU only) */}
          {auditType === "sku_coverage" && impactMetrics.store_totals && (
            <div className="card">
              <h3 className="text-[11px] font-semibold mb-3 flex items-center gap-1.5 text-dark-text">
                <Store size={12} className="text-emerald-400" />
                Description & Attribute Coverage per Store
              </h3>
              <div className="grid grid-cols-4 gap-2">
                {(["tdo", "wdo", "kos", "im"] as const).map(s => {
                  const total = impactMetrics.store_totals[s] || 0;
                  const descOk = impactMetrics.store_desc_ok?.[s] || 0;
                  const optsOk = impactMetrics.store_opts_ok?.[s] || 0;
                  return (
                    <div key={s} className="bg-dark-bg3 rounded-lg p-2.5 text-center">
                      <div className="text-[9px] text-dark-text3 uppercase mb-1">{STORE_LABELS[s]}</div>
                      <div className="text-xs font-bold text-dark-text mb-1">{total} products</div>
                      <div className="flex justify-between text-[9px] px-1">
                        <span className="text-emerald-400">Desc: {descOk}/{total}</span>
                        <span className="text-sky-400">Attr: {optsOk}/{total}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
              {impactMetrics.tdo_vendor && impactMetrics.tdo_vendor.total > 0 && (
                <div className="mt-3 pt-3 border-t border-dark-border">
                  <div className="text-[10px] text-dark-text3 mb-2">
                    <strong className="text-indigo-400">The Dress Outlet</strong> — {impactMetrics.tdo_vendor.total} products across stores:
                  </div>
                  <div className="flex gap-2 text-[9px]">
                    {(["tdo", "wdo", "kos", "im"] as const).map(s => (
                      <span key={s} className="bg-dark-bg2 px-2 py-1 rounded border border-dark-border">
                        {s.toUpperCase()}: {impactMetrics.tdo_vendor[`on_${s}`] || 0}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Main Table */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by vendor..."
                  className="input-field pl-7 w-full text-[11px]"
                />
              </div>
              <span className="text-[10px] text-dark-text3 shrink-0">
                {filtered.length.toLocaleString()} of {items.length.toLocaleString()} vendors
              </span>
            </div>

            {filtered.length > 0 ? (
              <div className="card overflow-hidden p-0">
                <div className="overflow-x-auto">
                  <ColorableTable id="listing-ListingAuditDrawer-1"><table className="w-full text-xs">
                    <thead>{renderHeaders()}</thead>
                    <tbody>
                      {filtered.map((item: any, i: number) => renderRow(item, i))}
                    </tbody>
                  </table></ColorableTable>
                </div>
                {items.length > filtered.length && (
                  <div className="px-3 py-2 border-t border-dark-border text-[10px] text-dark-text3">
                    Filtered: showing {filtered.length.toLocaleString()} of {items.length.toLocaleString()} vendors
                  </div>
                )}
              </div>
            ) : (
              <div className="card text-center py-8 text-dark-text3 text-xs">
                {search ? "No vendors match your search" : "No issues found"}
              </div>
            )}
          </div>
        </div>
      </div>
    </div></PageOverlay>
  );
}