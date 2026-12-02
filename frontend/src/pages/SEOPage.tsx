// SEO dashboard → Search Console mirror (components/seo-console).
// The legacy SEO tabs below are commented out and nothing in seo-console imports
// them; delete this commented block plus components/seo, store/seoApi.ts and
// backend routes/seo + services/seo once the new dashboard is signed off.
import SearchConsolePage from "../components/seo-console/SearchConsolePage";

export default function SEOPage() {
  return <SearchConsolePage />;
}

// ───────────────────────── Legacy SEO page (hidden) ─────────────────────────
// import { lazy, useState, useEffect, useMemo } from "react";
// import { useDashboardMenu } from "../context/DashboardMenuContext";
// import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
// import type { SectionAccess } from "../types";
// import { useSearchParams } from "react-router-dom";
// import {
//   Calendar, Search, CheckCircle2, ExternalLink,
//   BarChart2, ShoppingBag, Sparkles, FileSpreadsheet
// } from "lucide-react";
//
// import { LazyPane } from "../lib/lazyPane";
//
// const OrganicAuditTab = lazy(() => import("../components/seo/organicaudit/OrganicAuditTab"));
// const SEOSheetDataTab = lazy(() => import("../components/seo/sheetdata/SEOSheetDataTab"));
// const SEOWorkOrderModal = lazy(() => import("../components/workorders/SEOWorkOrderModal"));
// import { seoApi } from "../store/seoApi";
//
// interface Props {
//   auth: {
//     canView: (s: string) => boolean;
//     canEdit: (s: string) => boolean;
//     canSubViewSeoSheetData?: (s: string) => boolean;
//     user?: { role: string } | null;
//     sections?: SectionAccess | null;
//   };
// }
//
// const TABS = ["organic-audit", "sheet-data", "connection_sheet", "connections"] as const;
// type Tab = typeof TABS[number];
// const DEFAULT_TAB: Tab = TABS[0];
// const TAB_LABELS: Record<Tab, string> = {
//   "organic-audit":   "GA4 & GSC",
//   "sheet-data":      "Sheet Data",
//   "connection_sheet": "Connection Sheet",
//   "connections":     "Connections",
// };
//
// const PRESETS: { label: string; days: number }[] = [
//   { label: "7d", days: 7 },
//   { label: "14d", days: 14 },
//   { label: "30d", days: 30 },
//   { label: "60d", days: 60 },
//   { label: "90d", days: 90 },
// ];
//
// function isoDay(d: Date): string {
//   return d.toISOString().slice(0, 10);
// }
//
// function todayISO(): string {
//   return isoDay(new Date());
// }
//
// function daysAgoISO(n: number): string {
//   const d = new Date();
//   d.setDate(d.getDate() - n);
//   return isoDay(d);
// }
//
// function diffDays(start: string, end: string): number {
//   return Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
// }
//
// export default function SEOPage({ auth }: Props) {
//   const [searchParams, setSearchParams] = useSearchParams();
//   const rawQueryTab = searchParams.get("tab");
//   const queryTab = rawQueryTab as Tab;
//   const initialTab: Tab =
//     queryTab && (TABS as readonly string[]).includes(queryTab) ? queryTab : DEFAULT_TAB;
//   const [requestedTab, setTab] = useState<Tab>(initialTab);
//
//   // Per-person keys (Settings → Access Control → Configure) and global tab switches (Settings → Menu).
//   const { dashboards } = useDashboardMenu();
//   const seoDashboard = dashboards.find(item => item.id === "seo");
//   const canUseSeo = (name: string) =>
//     canUseDashboardFeature(seoDashboard, `can_feature_seo_${name}`, auth.user?.role, auth.sections?.seo, dashboards);
//   const tabOn = (key: string) => isDashboardTabOn(dashboards, "seo", key);
//   const tabs = useMemo(() => {
//     const list: Tab[] = ["organic-audit"];
//     if ((auth.canSubViewSeoSheetData?.("seo") ?? true) && tabOn("sheet_data")) list.push("sheet-data");
//     if (canUseSeo("connection_sheet") && tabOn("connection_sheet")) list.push("connection_sheet");
//     if (canUseSeo("connections") && tabOn("connections")) list.push("connections");
//     return list;
//     // eslint-disable-next-line react-hooks/exhaustive-deps -- canUseSeo/tabOn read auth and dashboards
//   }, [auth, dashboards, seoDashboard]);
//   const tab = tabs.includes(requestedTab) ? requestedTab : DEFAULT_TAB;
//   const organicAccess = {
//     technicalAudit: canUseSeo("technical_audit"),
//     pageReports: canUseSeo("page_reports"),
//     errors404: canUseSeo("404_errors"),
//     imagePreview: canUseSeo("image_preview"),
//   };
//
//   useEffect(() => {
//     if (!tabs.includes(requestedTab)) {
//       setTab("organic-audit");
//       setSearchParams(prev => {
//         prev.set("tab", "organic-audit");
//         return prev;
//       });
//     }
//   }, [tabs, requestedTab, setSearchParams]);
//
//   useEffect(() => {
//     const rawTab = searchParams.get("tab");
//     const qTab = rawTab as Tab;
//     if (qTab && tabs.includes(qTab) && qTab !== tab) {
//       setTab(qTab);
//     }
//   }, [searchParams, tab, tabs]);
//
//   const [startDate, setStartDate] = useState<string>(daysAgoISO(29));
//   const [endDate, setEndDate] = useState<string>(todayISO());
//   const [assigningMetric, setAssigningMetric] = useState<{ metricName: string; metricValue: string; description?: string } | null>(null);
//   const [connectionSubTab, setConnectionSubTab] = useState<"organic" | "sheet">("organic");
//   const [connectionOrganicSubTab, setConnectionOrganicSubTab] = useState<"technical" | "pages" | "errors">("technical");
//
//   // Source timestamps observe existing data; this diagnostic view must never
//   // start requests or keep operational queries refreshing in the background.
//   const timestampOptions = { skip: tab !== "connection_sheet" };
//   const { fulfilledTimeStamp: gscAuditFetchedAt } = seoApi.endpoints.getGSCAudit.useQueryState({ startDate, endDate }, timestampOptions);
//   const { fulfilledTimeStamp: gscPagesFetchedAt } = seoApi.endpoints.getGSCPages.useQueryState({ startDate, endDate }, timestampOptions);
//   const { fulfilledTimeStamp: organicAuditFetchedAt } = seoApi.endpoints.getOrganicAudit.useQueryState({ startDate, endDate }, timestampOptions);
//   const { fulfilledTimeStamp: seoSheetDataFetchedAt } = seoApi.endpoints.getSEOSheetData.useQueryState(undefined, timestampOptions);
//
//   function applyPreset(days: number) {
//     setStartDate(daysAgoISO(days - 1));
//     setEndDate(todayISO());
//   }
//
//   const currentSpan = diffDays(startDate, endDate);
//   const activePreset = PRESETS.find(p => p.days === currentSpan && endDate === todayISO());
//
//   return (
//     <div className="p-6 max-w-[1400px]">
//       {/* Header */}
//       <div className="flex items-center justify-between mb-5">
//         <div>
//           <h1 className="text-xl font-bold flex items-center gap-2">
//             <Search size={20} className="text-indigo-400" />
//             SEO Dashboard
//           </h1>
//           <p className="text-xs text-dark-text3 mt-0.5">
//             Organic-search-only metrics
//           </p>
//         </div>
//         <div className="flex items-center gap-2">
//           {/* Quick preset chips */}
//           <div className="flex items-center gap-1 bg-dark-bg2 border border-dark-border rounded-lg p-0.5">
//             {PRESETS.map(p => (
//               <button
//                 key={p.days}
//                 onClick={() => applyPreset(p.days)}
//                 className={`text-[11px] px-2 py-1 rounded-md font-semibold transition-colors ${activePreset?.days === p.days
//                   ? "bg-indigo-500/10 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200"
//                   : "text-dark-text3 hover:text-dark-text2"
//                   }`}
//                 title={`Last ${p.days} days`}
//               >
//                 {p.label}
//               </button>
//             ))}
//           </div>
//           {/* Date range picker */}
//           <div className="flex items-center gap-1.5 bg-dark-bg2 border border-dark-border rounded-lg px-2 py-1">
//             <Calendar size={12} className="text-dark-text3" />
//             <input
//               type="date"
//               value={startDate}
//               max={endDate}
//               onChange={(e) => setStartDate(e.target.value)}
//               className="bg-transparent text-[11px] text-dark-text2 outline-none cursor-pointer [color-scheme:dark]"
//               title="Start date"
//             />
//             <span className="text-[10px] text-dark-text3">→</span>
//             <input
//               type="date"
//               value={endDate}
//               min={startDate}
//               max={todayISO()}
//               onChange={(e) => setEndDate(e.target.value)}
//               className="bg-transparent text-[11px] text-dark-text2 outline-none cursor-pointer [color-scheme:dark]"
//               title="End date"
//             />
//             <span className="text-[9px] text-dark-text3 ml-0.5 tabular-nums">{currentSpan}d</span>
//           </div>
//         </div>
//       </div>
//
//       {/* Tabs */}
//       <div className="flex gap-1 mb-5 border-b border-dark-border pb-0">
//         {tabs.map(t => (
//           <button
//             key={t}
//             onClick={() => {
//               setSearchParams(prev => {
//                 prev.set("tab", t);
//                 return prev;
//               });
//             }}
//             className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors ${
//               tab === t
//                 ? "bg-dark-accent !text-white border border-dark-accent -mb-px"
//                 : "text-dark-text3 hover:text-dark-text2"
//             }`}
//           >
//             {TAB_LABELS[t]}
//           </button>
//         ))}
//       </div>
//
//       {/* ── Organic Audit tab ── */}
//       {tab === "organic-audit" && (
//         <LazyPane label="organic audit tab"><OrganicAuditTab
//           startDate={startDate}
//           endDate={endDate}
//           access={organicAccess}
//           onAssignTask={canUseSeo("assign_task") ? (name, value, desc) => setAssigningMetric({ metricName: name, metricValue: value, description: desc }) : undefined}
//         /></LazyPane>
//       )}
//
//       {/* ── Sheet Data tab ── */}
//       {tab === "sheet-data" && <LazyPane label="s e o sheet data tab"><SEOSheetDataTab auth={auth} /></LazyPane>}
//
//
//
//
//
//       {/* ── Connection Sheet tab ── */}
//       {tab === "connection_sheet" && (() => {
//         function formatDateTime(ts?: number | string | null): string {
//           if (!ts) return "Loading...";
//           try {
//             const d = new Date(ts);
//             if (isNaN(d.getTime())) return "Loading...";
//             const day = String(d.getDate()).padStart(2, '0');
//             const month = d.toLocaleString('default', { month: 'short' });
//             const year = d.getFullYear();
//             const time = d.toLocaleTimeString('default', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
//             return `${month}-${day}-${year} ${time}`;
//           } catch {
//             return "Loading...";
//           }
//         }
//
//         function CsMatrix({ cols }: { cols: { header: string; source: string; note?: string; updatedAt: string }[] }) {
//           return (
//             <div className="overflow-x-auto">
//               <table className="w-full text-left text-xs border-collapse">
//                 <thead>
//                   <tr className="border-b border-dark-border bg-dark-bg3 text-[11px] font-semibold text-dark-text2">
//                     <th className="px-4 py-3 min-w-[120px] sticky left-0 bg-dark-bg3 z-10">Name</th>
//                     {cols.map(c => (
//                       <th key={c.header} className="px-4 py-3 min-w-[130px] whitespace-nowrap">{c.header}</th>
//                     ))}
//                   </tr>
//                 </thead>
//                 <tbody className="divide-y divide-dark-border text-dark-text">
//                   <tr className="hover:bg-dark-bg3/50 transition-colors">
//                     <td className="px-4 py-3 font-semibold text-dark-text sticky left-0 bg-dark-bg2">Connection</td>
//                     {cols.map(c => (
//                       <td key={c.header} className="px-4 py-3">
//                         <div className="text-dark-text2">{c.source}</div>
//                         {c.note && <div className="text-[10px] text-dark-text3 mt-0.5">{c.note}</div>}
//                       </td>
//                     ))}
//                   </tr>
//                   <tr className="hover:bg-dark-bg3/50 transition-colors">
//                     <td className="px-4 py-3 font-semibold text-dark-text sticky left-0 bg-dark-bg2">Updated At</td>
//                     {cols.map(c => (
//                       <td key={c.header} className="px-4 py-3 text-dark-text2 tabular-nums">{c.updatedAt || "-"}</td>
//                     ))}
//                   </tr>
//                 </tbody>
//               </table>
//             </div>
//           );
//         }
//
//         const technicalUpdatedAt = formatDateTime(gscAuditFetchedAt);
//         const pageReportsUpdatedAt = formatDateTime(gscPagesFetchedAt);
//         const fourOhFourUpdatedAt = formatDateTime(organicAuditFetchedAt);
//         const sheetDataUpdatedAt = formatDateTime(seoSheetDataFetchedAt);
//
//         const technicalCols = [
//           { header: "Type", source: "Google Search Console API", updatedAt: technicalUpdatedAt },
//           { header: "URL / Resource", source: "Google Search Console API", updatedAt: technicalUpdatedAt },
//           { header: "Issue", source: "Google Search Console API", updatedAt: technicalUpdatedAt },
//           { header: "Category", source: "Google Search Console API", updatedAt: technicalUpdatedAt },
//           { header: "Severity", source: "Google Search Console API", updatedAt: technicalUpdatedAt },
//         ];
//
//         const pageReportsCols = [
//           { header: "Page URL", source: "Google Search Console API", updatedAt: pageReportsUpdatedAt },
//           { header: "Prev Clicks", source: "Google Search Console API", updatedAt: pageReportsUpdatedAt },
//           { header: "Current Clicks", source: "Google Search Console API", updatedAt: pageReportsUpdatedAt },
//           { header: "Click Change", source: "Calculated (GSC API)", note: "Current Clicks − Prev Clicks", updatedAt: pageReportsUpdatedAt },
//           { header: "Prev Impressions", source: "Google Search Console API", updatedAt: pageReportsUpdatedAt },
//           { header: "Current Impressions", source: "Google Search Console API", updatedAt: pageReportsUpdatedAt },
//         ];
//
//         const errorsCols = [
//           { header: "Page URL", source: "Google Analytics 4 API", updatedAt: fourOhFourUpdatedAt },
//           { header: "Sessions", source: "Google Analytics 4 API", updatedAt: fourOhFourUpdatedAt },
//           { header: "Issues", source: "Calculated (GA4 API)", note: "Filters for 404 page path/response status", updatedAt: fourOhFourUpdatedAt },
//         ];
//
//         const sheetDataCols = [
//           { header: "TDO", source: "Google Sheets API", updatedAt: sheetDataUpdatedAt },
//           { header: "pages", source: "Google Sheets API", updatedAt: sheetDataUpdatedAt },
//           { header: "Kos product issue", source: "Google Sheets API", updatedAt: sheetDataUpdatedAt },
//           { header: "Wholesaletdo", source: "Google Sheets API", updatedAt: sheetDataUpdatedAt },
//         ];
//
//         const SUB_TABS = [
//           { key: "organic", label: "GA4 & GSC" },
//           { key: "sheet", label: "Sheet Data" },
//         ] as const;
//
//         const ORGANIC_SUB_TABS = [
//           { key: "technical", label: "Technical Audit" },
//           { key: "pages", label: "Page Reports" },
//           { key: "errors", label: "404 Errors" },
//         ] as const;
//
//         return (
//           <div className="space-y-4">
//             {/* Main Sub-tab Bar */}
//             <div className="flex gap-1 border-b border-dark-border">
//               {SUB_TABS.map(t => (
//                 <button
//                   key={t.key}
//                   type="button"
//                   onClick={() => setConnectionSubTab(t.key)}
//                   className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors border-t border-x border-transparent ${
//                     connectionSubTab === t.key
//                       ? "bg-dark-bg2 text-dark-text border-dark-border border-b-dark-bg2 -mb-px"
//                       : "text-dark-text3 hover:text-dark-text2"
//                   }`}
//                 >
//                   {t.label}
//                 </button>
//               ))}
//             </div>
//
//             {/* Main sub-tab contents */}
//             {connectionSubTab === "organic" && (
//               <div className="space-y-3">
//                 {/* Nested Organic Sub-tab Bar */}
//                 <div className="flex gap-1 border-b border-dark-border/60">
//                   {ORGANIC_SUB_TABS.map(t => (
//                     <button
//                       key={t.key}
//                       type="button"
//                       onClick={() => setConnectionOrganicSubTab(t.key)}
//                       className={`px-3 py-1.5 text-[11px] font-medium rounded-t-lg transition-colors border-t border-x border-transparent ${
//                         connectionOrganicSubTab === t.key
//                           ? "bg-dark-bg2 text-dark-text border-dark-border border-b-dark-bg2 -mb-px"
//                           : "text-dark-text3 hover:text-dark-text2"
//                       }`}
//                     >
//                       {t.label}
//                     </button>
//                   ))}
//                 </div>
//                 <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
//                   {connectionOrganicSubTab === "technical" && <CsMatrix cols={technicalCols} />}
//                   {connectionOrganicSubTab === "pages" && <CsMatrix cols={pageReportsCols} />}
//                   {connectionOrganicSubTab === "errors" && <CsMatrix cols={errorsCols} />}
//                 </div>
//               </div>
//             )}
//
//             {connectionSubTab === "sheet" && (
//               <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
//                 <CsMatrix cols={sheetDataCols} />
//               </div>
//             )}
//           </div>
//         );
//       })()}
//
//       {/* ── Connections tab ── */}
//       {tab === "connections" && <ConnectionsTab />}
//
//       {assigningMetric && (
//         <LazyPane label="s e o work order modal"><SEOWorkOrderModal
//           seoMetric={assigningMetric}
//           onClose={() => setAssigningMetric(null)}
//           onSuccess={() => setAssigningMetric(null)}
//         /></LazyPane>
//       )}
//     </div>
//   );
// }
//
// // ── Connections Tab — SEO-related connections ─────────────────────────────
// const SEO_CONNECTIONS = [
//   {
//     name: "Google Analytics 4",
//     type: "Analytics Data API",
//     icon: BarChart2,
//     tone: "indigo",
//     description: "Live traffic, sessions, users, engagement, and organic search performance metrics.",
//     usedIn: ["GA4 & GSC"],
//     details: [
//       { label: "Default property", value: "348087917" },
//       { label: "Metric windows", value: "7 / 14 / 30 / 60 / 90 days" },
//     ],
//   },
//   {
//     name: "Google Sheets API",
//     type: "Google Spreadsheet API",
//     icon: FileSpreadsheet,
//     tone: "emerald",
//     description: "Fetches and stores marketing campaign keywords, exclusions, task orders, and Kos product issue lists.",
//     usedIn: ["Sheet Data"],
//     details: [
//       { label: "Sheet ID", value: "1lFm87QwBxvttaQkJRWzfomlGdjbAABXcZT2EV2WYhJ8" },
//       { label: "Tabs Configured", value: "TDO, pages, Kos product issue, Wholesaletdo" },
//     ],
//   },
//   {
//     name: "Google Search Console",
//     type: "Search Console API",
//     icon: Search,
//     tone: "amber",
//     description: "Used to fetch organic search impressions, clicks, keyword rankings, and run cumulative GSC URL indexing audits.",
//     usedIn: ["GA4 & GSC"],
//     details: [
//       { label: "Default Property", value: "sc-domain:thedressoutlet.com" },
//       { label: "Inspection limit", value: "2,000 URLs / day" },
//     ],
//   },
// ];
//
// function toneBg(tone: string) {
//   if (tone === "emerald") return "bg-emerald-500/10 text-emerald-300 border-emerald-500/20";
//   if (tone === "amber") return "bg-amber-500/10 text-amber-300 border-amber-500/20";
//   return "bg-indigo-500/10 text-indigo-300 border-indigo-500/20";
// }
//
// function ConnectionsTab() {
//   return (
//     <div>
//       <div className="flex items-center gap-2 mb-5">
//         <CheckCircle2 size={14} className="text-emerald-400" />
//         <span className="text-xs text-dark-text3">{SEO_CONNECTIONS.length} connections</span>
//       </div>
//       <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
//         {SEO_CONNECTIONS.map((c) => {
//           const Icon = c.icon;
//           return (
//             <div key={c.name} className="card border-dark-border hover:border-indigo-500/30 transition-all">
//               <div className="flex items-start gap-3 mb-4">
//                 <div className={`w-9 h-9 rounded-lg flex items-center justify-center border ${toneBg(c.tone)}`}>
//                   <Icon size={16} />
//                 </div>
//                 <div>
//                   <h4 className="text-sm font-bold text-dark-text">{c.name}</h4>
//                   <p className="text-[11px] text-dark-text3">{c.type}</p>
//                 </div>
//               </div>
//               <p className="text-xs text-dark-text3 mb-4 leading-relaxed">{c.description}</p>
//               <div className="mb-4">
//                 <div className="text-[11px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
//                 <div className="flex flex-wrap gap-1.5">
//                   {c.usedIn.map((item) => (
//                     <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">{item}</span>
//                   ))}
//                 </div>
//               </div>
//               <div className="border-t border-dark-border/40 pt-3 space-y-2 text-xs">
//                 {c.details.map((d: any) => (
//                   <div key={d.label} className="flex justify-between items-center gap-3">
//                     <span className="text-dark-text3">{d.label}:</span>
//                     {d.href ? (
//                       <a href={d.href} target="_blank" rel="noopener noreferrer"
//                         className="text-emerald-400 hover:text-emerald-300 font-semibold flex items-center gap-1 underline">
//                         Open <ExternalLink size={10} />
//                       </a>
//                     ) : (
//                       <span className="text-dark-text2 font-semibold text-right">{d.value ?? ""}</span>
//                     )}
//                   </div>
//                 ))}
//               </div>
//             </div>
//           );
//         })}
//       </div>
//     </div>
//   );
// }
