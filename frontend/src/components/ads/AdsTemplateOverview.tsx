import ColorableTable from "../table/ColorableTable";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { formatMoney } from "./meta/metaKpis";
import { adsTemplateHierarchy, type AdsRecord } from "./adsTemplateHierarchy";

export function useAdsTemplateHierarchy(pageId: string | undefined, campaign: AdsRecord | null) {
  const rowId = campaign?._row_id;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; ads: Record<string, any>[]; range: string; error: string } | null>(null);
  const key = `${pageId}:${rowId}:${attempt}`;
  useEffect(() => {
    if (!pageId || !rowId) return;
    let cancelled = false;
    api.customPages.getAdsHierarchy(pageId, rowId).then(data => {
      if (!cancelled) setResult({ key, ads: data.ads, range: `${data.start} – ${data.end}`, error: "" });
    }).catch(error => {
      if (!cancelled) setResult({ key, ads: [], range: "", error: error?.message || "Could not load campaign ads." });
    });
    return () => { cancelled = true; };
  }, [pageId, rowId, key]);
  const current = result?.key === key ? result : null;
  const hierarchy = useMemo(() => campaign ? adsTemplateHierarchy(campaign, current?.ads || []) : { adSets: [], ads: [] }, [campaign, current]);
  return {
    ...hierarchy,
    loading: Boolean(pageId && rowId && !current), error: current?.error || "", range: current?.range || "",
    retry: () => setAttempt(value => value + 1),
  };
}

const metrics = ["Spend", "Purchase Value", "Purchases", "ROAS", "CPA", "CTR", "Clicks", "Impressions", "Reach", "Frequency", "CPC", "CPM", "Views", "Likes", "Shares", "Add to Cart", "Content Views"];
const moneyFields = ["Spend", "Purchase Value", "CPA", "CPC", "CPM", "Daily Budget", "Lifetime Budget", "Budget Remaining"];
function display(row: AdsRecord, field: string) {
  const value = row[field];
  if (value == null || value === "") return "—";
  if (moneyFields.includes(field)) return formatMoney(Number(value), true, row["_Ads Currency"] || null);
  if (field === "ROAS") return `${Number(value).toFixed(2)}x`;
  if (field === "CTR") return `${Number(value).toFixed(2)}%`;
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString() : value;
}

export function AdsTemplateOverview({ row, children, loading, error, range, onOpen, onRetry }: {
  row: AdsRecord; children: AdsRecord[]; loading: boolean; error: string; range: string;
  onOpen: (row: AdsRecord) => void; onRetry: () => void;
}) {
  const isAd = row.Level === "Ad";
  const label = row.Level === "Ad set" ? "Ads" : "Ad sets";
  const image = row.Image;
  const managerUrl = row["Account ID"] && row["Campaign ID"] ? `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${encodeURIComponent(row["Account ID"])}&selected_campaign_ids=${encodeURIComponent(row["Campaign ID"])}` : "";
  let audience: Record<string, any> = {};
  try { audience = JSON.parse(row["Audience Details"] || "{}") || {}; } catch { /* Older rows may have no demographic report. */ }
  return <div className="space-y-4 p-4">
    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-dark-text3">
      <span>{row.Level || "Campaign"} · {row.Status || "Status not reported"}</span>
      {range && <span>Reporting period: {range}</span>}
      {row["_Ads Timezone"] && <span>{row["_Ads Timezone"]}</span>}
      {row["_Ads Account Name"] && <span>{row["_Ads Account Name"]}</span>}
      {managerUrl && <a href={managerUrl} target="_blank" rel="noopener noreferrer" className="text-indigo-500 underline">Open in Ads Manager</a>}
    </div>
    {isAd ? <div className="space-y-3">
      {row["Video URL"] && /^https?:\/\//i.test(row["Video URL"]) ? <video controls preload="metadata" src={row["Video URL"]} poster={image} className="max-h-96 w-full rounded-lg" />
        : image && /^https?:\/\//i.test(image) ? <img src={image} alt={`Creative for ${row.Name}`} className="max-h-96 w-full rounded-lg object-contain" />
        : <p className="text-xs text-slate-600 dark:text-dark-text3">No creative preview reported.</p>}
      {row["Preview Source"] === "catalog" && <p className="text-xs text-slate-600 dark:text-dark-text3">Catalog sample; the delivered creative may vary.</p>}
      {row["Landing Page"] && /^https?:\/\//i.test(row["Landing Page"]) && <a href={row["Landing Page"]} target="_blank" rel="noopener noreferrer" className="block break-all text-xs text-indigo-500 underline">Open landing page</a>}
      <p className="text-xs text-slate-600 dark:text-dark-text3">Placements: {row["Placement / Position"] || "Not reported"}</p>
    </div> : <>
      <h3 className="text-sm font-semibold text-slate-900 dark:text-dark-text">{label}</h3>
      {loading ? <p role="status" className="text-xs text-slate-600 dark:text-dark-text3">Loading {label.toLowerCase()}…</p>
        : error ? <p role="alert" className="text-xs text-red-500">{error} <button type="button" onClick={onRetry} className="underline">Retry</button></p>
        : children.length ? <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-dark-border"><ColorableTable id="ads-AdsTemplateOverview-1"><table className="w-full min-w-[480px] text-xs" aria-label={label}>
          <thead className="bg-slate-50 text-left text-slate-600 dark:bg-dark-bg3 dark:text-dark-text3"><tr>{["Name", "Status", "Spend", "Purchases", "ROAS"].map(field => <th key={field} className="whitespace-nowrap p-3">{field}</th>)}</tr></thead>
          <tbody>{children.map(child => <tr key={child._row_id} className="border-t border-slate-200 dark:border-dark-border">
            <td className="min-w-40 p-3"><button type="button" onClick={() => onOpen(child)} className="text-left font-semibold text-indigo-600 hover:underline dark:text-indigo-400">{child.Name}</button></td>
            {["Status", "Spend", "Purchases", "ROAS"].map(field => <td key={field} className="whitespace-nowrap p-3 text-slate-700 dark:text-dark-text2">{display(child, field)}</td>)}
          </tr>)}</tbody>
        </table></ColorableTable></div> : <p className="text-xs text-slate-600 dark:text-dark-text3">No {label.toLowerCase()} reported for this campaign and period.</p>}
    </>}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {metrics.map(field => <div key={field} className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-dark-border dark:bg-dark-bg2">
        <div className="text-[11px] text-slate-600 dark:text-dark-text3">{field === "Purchase Value" ? "Meta purchase value" : field === "CPA" ? "Cost per purchase" : field}</div>
        <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-dark-text">{display(row, field)}</div>
      </div>)}
    </div>
    {!isAd && <div className="flex flex-wrap gap-4 text-xs text-slate-600 dark:text-dark-text3">{["Daily Budget", "Lifetime Budget", "Budget Remaining"].filter(field => row[field]).map(field => <span key={field}>{field}: {display(row, field)}</span>)}</div>}
    {Object.keys(audience).length > 0 && <div className="rounded-lg border border-slate-200 p-3 text-xs text-slate-600 dark:border-dark-border dark:text-dark-text3">
      <h4 className="mb-2 font-semibold">Audience delivery</h4>
      <div className="flex flex-wrap gap-4">{["female", "male", "other"].map(gender => <span key={gender} className="capitalize">{gender}: {formatMoney(audience?.[gender]?.spend ?? null, true, row["_Ads Currency"] || null)}</span>)}</div>
    </div>}
  </div>;
}
