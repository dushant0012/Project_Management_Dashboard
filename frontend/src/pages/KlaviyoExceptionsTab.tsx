import ColorableTable from "../components/table/ColorableTable";
import React, { useState, useMemo } from "react";
import {
  AlertTriangle, Zap, BarChart2, Clock, DollarSign,
  TrendingUp, AlertCircle, ArrowUp, ArrowDown, ArrowUpDown,
} from "lucide-react";
import { useGetKlaviyoExceptionsQuery } from "../store/klaviyoApi";
import { PageLoadError } from "../components/ui/PageLoader";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";

interface Props {
  filterTab?: string;
  excludeTab?: string;
  compact?: boolean;
  defaultTab?: string;
}

const cleanText = (val: any): string => {
  if (typeof val !== "string") return String(val ?? "");
  return val.replace(/[ðâ¸œ]/g, "").trim();
};

const isCellEmpty = (val: any) =>
  !val || (typeof val === "string" && (val.trim() === "" || val.trim() === "—" || val.trim() === "-"));

function parseMoney(s: string): number {
  return parseFloat(s.replace(/[^0-9.-]/g, "")) || 0;
}

function parsePct(s: string): number {
  return parseFloat(s.replace("%", "")) || 0;
}

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

// ── Sortable table helpers ────────────────────────────────────────────────────
type SortKey = string;
type SortDir = "asc" | "desc";

function useSortable<T>(items: T[], defaultKey: SortKey, defaultDir: SortDir = "desc") {
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: defaultKey, dir: defaultDir });
  const sorted = useMemo(() => {
    return [...items].sort((a, b) => {
      const aVal = String(a[sort.key as keyof T] ?? "");
      const bVal = String(b[sort.key as keyof T] ?? "");
      const aNum = parseFloat(aVal.replace(/[^0-9.-]/g, "")) || 0;
      const bNum = parseFloat(bVal.replace(/[^0-9.-]/g, "")) || 0;
      const useNum = !isNaN(aNum) && !isNaN(bNum);
      const cmp = useNum ? aNum - bNum : aVal.localeCompare(bVal);
      return sort.dir === "desc" ? -cmp : cmp;
    });
  }, [items, sort]);
  const toggle = (key: SortKey) => {
    setSort(prev => prev.key === key ? { key, dir: prev.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" });
  };
  const sortIcon = (key: SortKey) => {
    const isActive = sort.key === key;
    const Icon = !isActive ? ArrowUpDown : sort.dir === "desc" ? ArrowDown : ArrowUp;
    return <Icon size={10} className="inline ml-1" />;
  };
  return { sorted, toggle, sortIcon, sortKey: sort.key, sortDir: sort.dir };
}

function SortTh({ label, sortKey, active, onToggle }: {
  label: string; sortKey: string; active: boolean; onToggle: () => void;
}) {
  return (
    <th className="text-right py-2.5 font-semibold cursor-pointer select-none hover:text-dark-text transition-colors" onClick={onToggle}>
      <span className="inline-flex items-center gap-1">
        {label}
        {active ? (sortKey.endsWith("-asc") ? <ArrowUp size={10} /> : <ArrowDown size={10} />) : <ArrowUpDown size={10} className="opacity-30" />}
      </span>
    </th>
  );
}

// ── Flow Revenue Renderer (sortable) ──────────────────────────────────────────
function FlowRevenueRenderer({ tabData }: { tabData: { headers: string[]; rows: any[] } }) {
  const { rows } = tabData;
  const numericCols = ["30d Revenue", "Prev 30d Revenue", "Revenue Δ%", "30d Delivered", "Open Rate", "Click Rate"];
  const sortableHeaders = ["Flow Name", "Status", ...numericCols];

  const [sortKey, setSortKey] = useState("30d Revenue");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const toggle = (key: string) => {
    if (sortKey === key) {
      setSortDir(prev => prev === "desc" ? "asc" : "desc");
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const sorted = useMemo(() => {
    return [...rows].sort((a, b) => {
      const rawA = String(a[sortKey as keyof typeof a] ?? "");
      const rawB = String(b[sortKey as keyof typeof b] ?? "");
      const isNumeric = numericCols.includes(sortKey);
      const aVal = isNumeric ? parseMoney(rawA) || parsePct(rawA) : rawA.toLowerCase();
      const bVal = isNumeric ? parseMoney(rawB) || parsePct(rawB) : rawB.toLowerCase();
      const cmp = typeof aVal === "number" ? (aVal as number) - (bVal as number) : String(aVal).localeCompare(String(bVal));
      return sortDir === "desc" ? -cmp : cmp;
    });
  }, [rows, sortKey, sortDir]);

  const Sorter = ({ col }: { col: string }) => {
    const isActive = sortKey === col;
    const Icon = !isActive ? ArrowUpDown : sortDir === "desc" ? ArrowDown : ArrowUp;
    return <Icon size={10} className={`ml-1 inline ${isActive ? "text-indigo-300" : "opacity-30"}`} />;
  };

  // Compute Revenue Snapshot totals from flow data
  const total30dRev = rows.reduce((s, r) => s + parseMoney(r["30d Revenue"] || "0"), 0);
  const totalPrevRev = rows.reduce((s, r) => s + parseMoney(r["Prev 30d Revenue"] || "0"), 0);
  const totalDelivered = rows.reduce((s, r) => s + (parseInt(String(r["30d Delivered"] ?? "0")) || 0), 0);

  return (
    <div className="space-y-4">
      {/* Revenue Snapshot KPI cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3 py-2.5">
          <div className="text-[10px] text-dark-text3 font-medium uppercase tracking-wide">30d Revenue</div>
          <div className="text-lg font-bold text-emerald-400 mt-1">{fmtCurrency(total30dRev)}</div>
        </div>
        <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 px-3 py-2.5">
          <div className="text-[10px] text-dark-text3 font-medium uppercase tracking-wide">Prev 30d Revenue</div>
          <div className="text-lg font-bold text-dark-text mt-1">{fmtCurrency(totalPrevRev)}</div>
        </div>
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2.5">
          <div className="text-[10px] text-dark-text3 font-medium uppercase tracking-wide">Revenue Δ%</div>
          <div className={`text-lg font-bold mt-1 ${totalPrevRev ? (total30dRev >= totalPrevRev ? "text-emerald-400" : "text-red-400") : "text-dark-text3"}`}>
            {totalPrevRev > 0 ? `${(((total30dRev - totalPrevRev) / totalPrevRev) * 100).toFixed(0)}%` : "N/A"}
          </div>
        </div>
        <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/5 px-3 py-2.5">
          <div className="text-[10px] text-dark-text3 font-medium uppercase tracking-wide">30d Delivered</div>
          <div className="text-lg font-bold text-dark-text mt-1">{totalDelivered.toLocaleString()}</div>
        </div>
      </div>

      {/* Flow Revenue table */}
      <div className="overflow-x-auto">
        <ColorableTable id="KlaviyoExceptionsTab-1"><table className="w-full text-xs">
          <thead className="sticky top-0 bg-dark-bg2 z-10">
            <tr className="text-dark-text3 border-b-2 border-dark-border text-[10px] bg-dark-bg2">
              {sortableHeaders.map(h => (
                <th key={h} className={`py-2.5 font-semibold cursor-pointer select-none hover:text-dark-text transition-colors ${h === "Flow Name" ? "text-left" : "text-right"}`} onClick={() => toggle(h)}>
                  <span className="inline-flex items-center gap-1">
                    {h}
                    <Sorter col={h} />
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td colSpan={sortableHeaders.length} className="py-8 text-center text-dark-text3 text-xs">
                  No flow revenue data available
                </td>
              </tr>
            ) : (
              sorted.map((row: any, i: number) => (
                <tr key={i} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors h-10">
                  <td className="py-2 pr-2 font-medium text-dark-text2 whitespace-nowrap">{row["Flow Name"] || ""}</td>
                  <td className="py-2 text-right">
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/10 text-emerald-400">LIVE</span>
                  </td>
                  <td className="py-2 text-right font-bold text-emerald-400">{row["30d Revenue"] || ""}</td>
                  <td className="py-2 text-right text-dark-text2">{row["Prev 30d Revenue"] || ""}</td>
                  <td className={`py-2 text-right font-medium ${String(row["Revenue Δ%"] || "").startsWith("-") ? "text-red-400" : "text-emerald-400"}`}>{row["Revenue Δ%"] || ""}</td>
                  <td className="py-2 text-right">{row["30d Delivered"] || ""}</td>
                  <td className="py-2 text-right">{row["Open Rate"] || ""}</td>
                  <td className="py-2 text-right">{row["Click Rate"] || ""}</td>
                </tr>
              ))
            )}
          </tbody>
        </table></ColorableTable>
      </div>
    </div>
  );
}

// ── Fix This Now (moved into Executive Summary) ──────────────────────────────
function FixThisNowSection({ tabData }: { tabData: { headers: string[]; rows: any[] } }) {
  const { headers, rows } = tabData;
  const sections: { title: string; rows: any[] }[] = [];
  let currentSection: { title: string; rows: any[] } = { title: "", rows: [] };

  rows.forEach(row => {
    const isEmptyRow = headers.every(h => isCellEmpty(row[h]));
    if (isEmptyRow) return;
    const hasOnlyFirstCell = headers.every((h, i) => i === 0 || isCellEmpty(row[h]));
    const firstCellText = cleanText(row[headers[0]] || "");
    const isSectionTitle = hasOnlyFirstCell && !isCellEmpty(firstCellText);
    if (isSectionTitle) {
      if (currentSection.rows.length > 0 || currentSection.title) sections.push(currentSection);
      currentSection = { title: firstCellText, rows: [] };
    } else {
      currentSection.rows.push(row);
    }
  });
  if (currentSection.rows.length > 0 || currentSection.title) sections.push(currentSection);

  const urgencyConfig = (title: string) => {
    const t = title.toUpperCase();
    if (t.includes("DO NOW")) return { color: "red", dot: "bg-red-500", label: "Do Now", badge: "bg-red-500/15 border-red-500/30 text-red-400" };
    if (t.includes("DO THIS WEEK")) return { color: "orange", dot: "bg-orange-500", label: "Do This Week", badge: "bg-orange-500/15 border-orange-500/30 text-orange-400" };
    if (t.includes("DO THIS MONTH")) return { color: "yellow", dot: "bg-yellow-400", label: "Do This Month", badge: "bg-yellow-500/15 border-yellow-500/30 text-yellow-400" };
    if (t.includes("MONEY")) return { color: "emerald", dot: "bg-emerald-500", label: "Revenue Loss", badge: "bg-emerald-500/15 border-emerald-500/30 text-emerald-400" };
    if (t.includes("NUMBERS") || t.includes("STATS")) return { color: "indigo", dot: "bg-indigo-500", label: "Stats", badge: "bg-indigo-500/15 border-indigo-500/30 text-indigo-400" };
    return { color: "dark", dot: "bg-dark-text3", label: title, badge: "bg-dark-bg border-dark-border text-dark-text3" };
  };

  const actionSections = sections.filter(s => {
    const t = s.title.toUpperCase();
    return t.includes("DO NOW") || t.includes("DO THIS WEEK") || t.includes("DO THIS MONTH");
  });
  const totalActions = actionSections.reduce((a, s) => a + s.rows.length, 0);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-sm font-semibold text-dark-text flex items-center gap-2">
            <AlertCircle size={15} className="text-red-400" />
            Fix This Now
            <span className="text-dark-text3 font-normal text-[11px]">— Action Checklist</span>
          </h3>
          <p className="text-[11px] text-dark-text3 mt-0.5">{totalActions} action items</p>
        </div>
        <div className="flex gap-2">
          {actionSections.map(s => {
            const u = urgencyConfig(s.title);
            return (
              <span key={s.title} className={`px-2.5 py-1 rounded-lg border text-[10px] font-bold ${u.badge}`}>
                {u.label} · {s.rows.length}
              </span>
            );
          })}
        </div>
      </div>

      {actionSections.map((sec, si) => {
        const u = urgencyConfig(sec.title);
        const borderColor = u.color === "red" ? "border-red-500/40" : u.color === "orange" ? "border-orange-500/40" : "border-yellow-500/40";
        const headerBg = u.color === "red" ? "bg-red-500/10" : u.color === "orange" ? "bg-orange-500/10" : "bg-yellow-500/10";
        const textColor = u.color === "red" ? "text-red-400" : u.color === "orange" ? "text-orange-400" : "text-yellow-400";
        return (
          <div key={si} className={`rounded-xl border ${borderColor} overflow-hidden`}>
            <div className={`flex items-center gap-2 px-4 py-2.5 ${headerBg} border-b ${borderColor}`}>
              <span className={`w-2 h-2 rounded-full ${u.dot} flex-shrink-0`} />
              <span className={`text-xs font-bold uppercase tracking-wider ${textColor}`}>{u.label}</span>
              <span className={`ml-auto px-2 py-0.5 rounded-full text-[10px] font-bold border ${u.badge}`}>{sec.rows.length} items</span>
            </div>
            <div className="divide-y divide-dark-border/20">
              {sec.rows.map((row, ri) => {
                const num = cleanText(row[headers[1]] || "");
                const task = cleanText(row[headers[2]] || "");
                const time = cleanText(row[headers[3]] || "");
                return (
                  <div key={ri} className="flex items-center gap-3 px-4 py-2.5 hover:bg-dark-bg3/20 transition-colors group">
                    <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold flex-shrink-0 ${u.color === "red" ? "bg-red-500 text-white" : u.color === "orange" ? "bg-orange-500 text-white" : "bg-yellow-500 text-black"}`}>
                      {num || (ri + 1)}
                    </span>
                    <span className="flex-1 text-sm font-medium text-dark-text2 leading-snug">{task}</span>
                    {time && (
                      <span className="text-[11px] text-dark-text3 whitespace-nowrap flex items-center gap-1">
                        <Clock size={10} /> {time}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Consolidated Executive Summary ────────────────────────────────────────────
function ConsolidatedExecutiveSummary({ exceptionsData }: { exceptionsData: Record<string, any> }) {
  const execData = exceptionsData["Executive Summary"];
  const fixThisNowData = exceptionsData["Fix This Now"];
  const flowRevenueData = exceptionsData["Flow Revenue"];

  // Parse priority actions from execData
  const parseSections = (data: any) => {
    if (!data) return [];
    const { headers, rows } = data;
    const sections: { title: string; rows: any[] }[] = [];
    let currentSection: { title: string; rows: any[] } = { title: "", rows: [] };
    (rows || []).forEach((row: any) => {
      const isEmptyRow = (headers || []).every((h: string) => isCellEmpty(row[h]));
      if (isEmptyRow) return;
      const hasOnlyFirstCell = (headers || []).every((h: string, i: number) => i === 0 || isCellEmpty(row[h]));
      const firstCellText = cleanText(row[headers?.[0] || ""] || "");
      if (hasOnlyFirstCell && !isCellEmpty(firstCellText)) {
        if (currentSection.rows.length > 0 || currentSection.title) sections.push(currentSection);
        currentSection = { title: firstCellText, rows: [] };
      } else {
        currentSection.rows.push(row);
      }
    });
    if (currentSection.rows.length > 0 || currentSection.title) sections.push(currentSection);
    return sections;
  };

  const sections = parseSections(execData);
  const prioritySection = sections.find(s => s.title.toUpperCase().includes("PRIORITY ACTIONS") || s.title.toUpperCase().includes("TOP 10"));
  const priorityRows = prioritySection ? prioritySection.rows.slice(1) : [];

  const sevColor = (sev: string) => {
    const s = sev?.toLowerCase();
    if (s === "critical") return { badge: "bg-red-500/15 text-red-400 border-red-500/30", dot: "bg-red-500" };
    if (s === "high") return { badge: "bg-orange-500/15 text-orange-400 border-orange-500/30", dot: "bg-orange-500" };
    if (s === "medium") return { badge: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30", dot: "bg-yellow-500" };
    return { badge: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30", dot: "bg-emerald-500" };
  };

  return (
    <div className="space-y-6">


      {/* Revenue Snapshot + Flow Revenue */}
      {flowRevenueData && flowRevenueData.rows && flowRevenueData.rows.length > 0 && (
        <div className="card">
          <div className="px-4 py-3 border-b border-dark-border/40 flex items-center gap-2 mb-4">
            <span className="w-1.5 h-4 rounded-full bg-emerald-500 inline-block" />
            <span className="text-xs font-bold text-dark-text uppercase tracking-wide">Flow Revenue (30d)</span>
          </div>
          <FlowRevenueRenderer tabData={flowRevenueData} />
        </div>
      )}

      {/* Fix This Now */}
      {fixThisNowData && fixThisNowData.rows && fixThisNowData.rows.length > 0 && (
        <div className="card">
          <FixThisNowSection tabData={fixThisNowData} />
        </div>
      )}

      {/* Top 10 Priority Actions */}
      {priorityRows.length > 0 && (
        <div className="card p-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-dark-border/40 flex items-center gap-2">
            <Zap size={13} className="text-yellow-400" />
            <span className="text-xs font-bold text-dark-text uppercase tracking-wide">Top 10 Priority Actions</span>
          </div>
          <div className="overflow-x-auto">
            <ColorableTable id="KlaviyoExceptionsTab-2"><table className="w-full text-xs">
              <thead>
                <tr className="border-b-2 border-dark-border bg-dark-bg2">
                  <th className="px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text3 uppercase tracking-wide w-8">#</th>
                  <th className="px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text3 uppercase tracking-wide whitespace-nowrap">Severity</th>
                  <th className="px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text3 uppercase tracking-wide whitespace-nowrap">Category</th>
                  <th className="px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text3 uppercase tracking-wide">Issue</th>
                  <th className="px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text3 uppercase tracking-wide whitespace-nowrap">Revenue Impact</th>
                  <th className="px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text3 uppercase tracking-wide">Summary</th>
                  <th className="px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text3 uppercase tracking-wide">Action</th>
                  <th className="px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text3 uppercase tracking-wide w-12">Score</th>
                </tr>
              </thead>
              <tbody>
                {priorityRows.map((row: any, ri: number) => {
                  const headers = execData?.headers || [];
                  const num = cleanText(row[headers[0]] || "");
                  const sev = cleanText(row[headers[1]] || "");
                  const cat = cleanText(row[headers[2]] || "");
                  const issue = cleanText(row[headers[3]] || "");
                  const impact = cleanText(row[headers[4]] || "");
                  const summary = cleanText(row[headers[5]] || "");
                  const action = cleanText(row[headers[6]] || "");
                  const score = cleanText(row[headers[7]] || "");
                  const colors = sevColor(sev);
                  return (
                    <tr key={ri} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors group h-10">
                      <td className="px-2 py-2 text-dark-text3 font-mono text-[11px] text-center">{num}</td>
                      <td className="px-2 py-2"><span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${colors.badge}`}>{sev}</span></td>
                      <td className="px-2 py-2 text-dark-text3 whitespace-nowrap text-[11px]">{cat}</td>
                      <td className="px-2 py-2 font-medium text-dark-text2 min-w-[140px] max-w-[200px]"><span className="block leading-snug">{issue}</span></td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        <span className={`text-[11px] font-semibold ${impact === "Unknown" ? "text-dark-text3" : "text-emerald-400"}`}>{impact}</span>
                      </td>
                      <td className="px-2 py-2 text-dark-text3 text-[11px] max-w-[200px]"><span className="block leading-snug line-clamp-2" title={summary}>{summary}</span></td>
                      <td className="px-2 py-2 text-indigo-300 text-[11px] max-w-[160px]"><span className="block leading-snug line-clamp-2" title={action}>{action}</span></td>
                      <td className="px-2 py-2 text-center"><span className="text-[11px] font-bold text-amber-400">{score}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table></ColorableTable>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Generic section renderer (kept for any remaining generic tabs) ────────────
function GenericTabRenderer({ tabData, compact }: { tabData: { headers: string[]; rows: any[] }; compact?: boolean }) {
  const { headers, rows } = tabData;
  const cellPadding = compact ? "py-1.5 pr-3 px-1" : "py-3 pr-6 px-2";
  const isFakeHeader = headers.some(h => h.startsWith("Col_"));

  const sections: { title?: string; rows: any[] }[] = [];
  let currentSection: { title?: string; rows: any[] } = { rows: [] };
  rows.forEach(row => {
    const isEmptyRow = headers.every(h => isCellEmpty(row[h]));
    if (isEmptyRow) return;
    const hasOnlyFirstCell = headers.every((h, i) => i === 0 || isCellEmpty(row[h]));
    const firstCellText = cleanText(row[headers[0]] || "");
    const isSectionTitle = hasOnlyFirstCell && !isCellEmpty(firstCellText);
    if (isSectionTitle) {
      if (currentSection.rows.length > 0 || currentSection.title) sections.push(currentSection);
      currentSection = { title: firstCellText, rows: [] };
    } else {
      currentSection.rows.push(row);
    }
  });
  if (currentSection.rows.length > 0 || currentSection.title) sections.push(currentSection);

  if (!isFakeHeader) {
    return (
      <div className="overflow-x-auto">
        <ColorableTable id="KlaviyoExceptionsTab-3"><table className="w-full text-xs text-left border-collapse">
          <thead className="bg-dark-bg2 z-10 shadow-sm border-b-2 border-dark-border">
            <tr className="text-dark-text3">
              {headers.map((header, idx) => (
                <th key={idx} className={`${cellPadding} font-semibold whitespace-nowrap`}>{header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIdx) => {
              if (headers.every(h => isCellEmpty(row[h]))) return null;
              return (
                <tr key={rowIdx} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors h-10">
                  {headers.map((header, colIdx) => {
                    let cellVal = row[header];
                    if (cellVal && typeof cellVal === "string" && cellVal.startsWith("http")) {
                      cellVal = <a href={cellVal} target="_blank" rel="noopener noreferrer" className="text-indigo-400 hover:underline">Link</a>;
                    }
                    const isCrit = typeof cellVal === "string" && (cellVal.includes("Critical") || cellVal.includes("URGENT") || cellVal === "High");
                    const isWarn = typeof cellVal === "string" && (cellVal.includes("Medium") || cellVal.includes("ACTION NEEDED") || cellVal.includes("WATCH"));
                    let cls = colIdx === 0 ? "font-medium text-dark-text2" : "text-dark-text3";
                    if (isCrit) cls = "text-red-400 font-semibold";
                    else if (isWarn) cls = "text-yellow-400 font-semibold";
                    return (
                      <td key={colIdx} className={`${cellPadding} ${cls}`}>
                        {isCellEmpty(cellVal) ? "" : cleanText(cellVal)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table></ColorableTable>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {sections.map((sec, sIdx) => (
        <div key={sIdx}>
          {sec.title && (
            <h5 className="py-2 px-3 font-bold text-indigo-300 text-[12px] tracking-wider uppercase border-l-2 border-indigo-500 bg-indigo-500/10 inline-block mb-3">
              {sec.title}
            </h5>
          )}
          <div className="overflow-x-auto">
            <ColorableTable id="KlaviyoExceptionsTab-4"><table className="w-full text-xs text-left border-collapse">
              <tbody>
                {sec.rows.map((row, rowIdx) => {
                  const isHeaderRow = rowIdx === 0;
                  return (
                    <tr key={rowIdx} className={`transition-colors ${isHeaderRow ? "border-b-2 border-dark-border/50 bg-dark-bg3/10 text-dark-text font-semibold" : "border-b border-dark-border/50 hover:bg-dark-bg3/50"} h-10`}>
                      {headers.map((header, colIdx) => {
                        const isColEmpty = sec.rows.every(r => isCellEmpty(r[header]));
                        if (isColEmpty) return null;
                        let cellVal = row[header];
                        if (cellVal && typeof cellVal === "string" && cellVal.startsWith("http")) {
                          cellVal = <a href={cellVal} target="_blank" rel="noopener noreferrer" className="text-indigo-400 hover:underline">Link</a>;
                        }
                        const isCrit = typeof cellVal === "string" && (cellVal.includes("Critical") || cellVal.includes("URGENT") || cellVal === "High");
                        const isWarn = typeof cellVal === "string" && (cellVal.includes("Medium") || cellVal.includes("ACTION NEEDED") || cellVal.includes("WATCH"));
                        let cls = colIdx === 0 && !isHeaderRow ? "font-medium text-dark-text2" : "text-dark-text3";
                        if (isHeaderRow) cls = "text-dark-text font-semibold tracking-wide";
                        if (isCrit) cls = "text-red-400 font-semibold";
                        else if (isWarn) cls = "text-yellow-400 font-semibold";
                        return (
                          <td key={colIdx} className={`${cellPadding} whitespace-nowrap ${cls}`}>
                            {isCellEmpty(cellVal) ? "" : cleanText(cellVal)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table></ColorableTable>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function KlaviyoExceptionsTab({ filterTab, excludeTab, compact, defaultTab }: Props = {}) {
  const { data: exceptionsData, isFetching, error, refetch } = useGetKlaviyoExceptionsQuery();

  const initialLoading = isFetching && !exceptionsData;
  return (
    <PageLoadingBoundary className="!h-auto !flex-none" name="Klaviyo exceptions" skeletonKey="klaviyo:exceptions" contentOnly loading={initialLoading} error={!initialLoading && Boolean(error || !exceptionsData)}>
      {error && exceptionsData && <div role="alert" className="mb-3 flex items-center justify-between gap-3 text-xs text-dark-text2"><span>Could not refresh exceptions. The last loaded data is still shown.</span><button type="button" disabled={isFetching} onClick={() => void refetch()} className="btn-secondary">Retry</button></div>}
      {initialLoading ? null : !exceptionsData ? (
        <PageLoadError name="Klaviyo exceptions" message="Exceptions data could not be loaded." onRetry={() => void refetch()} retrying={isFetching} />
      ) : <ConsolidatedExecutiveSummary exceptionsData={exceptionsData} />}
    </PageLoadingBoundary>
  );
}
