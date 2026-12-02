import { lazy, Suspense, useCallback, useEffect, useMemo, type ReactNode } from "react";
import { CustomPageRecordModal } from "../../custom-pages/CustomPageRecordModal";
import ColorableTable from "../../table/ColorableTable";
import { PRODUCT_TABLE_HEADER_PILL, PRODUCT_TABLE_HEADER_CELL } from "../../ProductTableChrome";
import { useUserPreferenceState } from "../../../hooks/useUserPreferenceState";
import { request } from "../../../lib/api";
import type { RowModalTabCustomization } from "../../../features/dashboardCustomization";
import type { ReachOutRecordStore } from "../../customer-master/bodies/ReachOutsBodies";
import { readStoredReachOuts, signedInName } from "../../customer-master/reachOutRecordStore";
import { META_LEGACY_TABLE_COLORS } from "./metaTablePresentation";
import type { buildMetaHierarchy, HierarchyRow } from "./metaHierarchy";
import AdThumbnail from "./AdThumbnail";

const ReachOutsBody = lazy(() => import("../../customer-master/bodies/ReachOutsBodies").then(module => ({ default: module.ReachOutsBody })));
export type MetaRecordLevel = "campaign" | "adset" | "ad";
export type MetaRecordSelection = { level: MetaRecordLevel; key: string };
const labels = { campaign: "Campaign", adset: "Ad set", ad: "Ad" };
const headers = ["Status", "Spend", "Meta purchase value", "Purchases", "ROAS", "CPA", "CTR"];
const defaultTabs: RowModalTabCustomization[] = [{ id: "builtin-notes", label: "Notes", visible: true, order: 2,
  contents: [{ id: "builtin-notes", label: "Notes", kind: "notes", source_column: "", order: 0 }] }];

export default function MetaRecordModal({ selection, hierarchy, siblings, onSelect, onClose, renderCells, adDetails,
  loading, error, onRetry, canEdit, canConfigure, canPreview, currency, start, end }: {
  selection: MetaRecordSelection; hierarchy: ReturnType<typeof buildMetaHierarchy>; siblings: HierarchyRow[];
  onSelect: (selection: MetaRecordSelection) => void; onClose: () => void;
  renderCells: (node: HierarchyRow, level: MetaRecordLevel) => ReactNode; adDetails?: ReactNode;
  loading: boolean; error: boolean; onRetry: () => void; canEdit: boolean; canConfigure: boolean; canPreview: boolean;
  currency: string | null; start?: string; end?: string;
}) {
  const { level, key } = selection;
  const nodes = level === "campaign" ? hierarchy.campaigns : level === "adset" ? hierarchy.adSets : hierarchy.ads;
  const node = nodes.find(row => row.key === key);
  const campaign = hierarchy.campaigns.find(row => row.key === node?.campaignKey);
  const adSet = hierarchy.adSets.find(row => row.key === node?.adSetKey);
  const children = level === "campaign" ? hierarchy.adSets.filter(row => row.campaignKey === key)
    : level === "adset" ? hierarchy.ads.filter(row => row.adSetKey === key) : [];
  const childLevel = level === "campaign" ? "adset" : "ad";
  const recordKey = `${level}:${node?.id || ""}`;
  const validKey = /^(campaign|adset|ad):[A-Za-z0-9_-]{1,64}$/.test(recordKey);
  const writable = canEdit && validKey;
  const [tabs, setTabs] = useUserPreferenceState<RowModalTabCustomization[]>("ads.record-popup.tabs", defaultTabs, canConfigure);
  const row = useMemo(() => node ? {
    _row_id: recordKey, Name: node.name, Level: labels[level], Campaign: node.campaign_name || campaign?.name || node.name,
    "Campaign ID": campaign?.id || node.campaign_id || (level === "campaign" ? node.id : ""),
    "Ad Set ID": adSet?.id || "", "Ad ID": level === "ad" ? node.id : "",
    Status: node.effective_status || "UNKNOWN", Spend: node.spend, "Meta purchase value": node.purchase_value,
    Purchases: node.purchases, ROAS: node.roas, CPA: node.cpa, CTR: node.ctr, Currency: currency || "Not reported",
    "Reporting period": `${start || ""} – ${end || ""}`,
  } : {}, [node, recordKey, level, campaign, adSet, currency, start, end]);
  const loadContent = useCallback(() => validKey
    ? request<{ items: Record<string, { value: Record<string, any> }> }>(`/ads/meta/records/${encodeURIComponent(recordKey)}/content`)
    : Promise.resolve({ items: {} }), [recordKey, validKey]);
  const saveContent = useCallback((content: { id: string; kind: string }, value: Record<string, any>, baseEntryIds?: number[]) => {
    if (!writable) return Promise.reject(new Error("This Ads record is read-only."));
    return request(`/ads/meta/records/${encodeURIComponent(recordKey)}/content`, {
      method: "PUT", body: JSON.stringify({ content_id: content.id, content_kind: content.kind, value, base_entry_ids: baseEntryIds }),
    });
  }, [recordKey, writable]);
  const reachoutStore = useMemo<ReachOutRecordStore>(() => ({
    load: async () => readStoredReachOuts((await loadContent()).items["connected-reachouts"]?.value?.entries, recordKey),
    save: (entries, previousRows = []) => saveContent({ id: "connected-reachouts", kind: "reachouts" }, { entries }, previousRows.map(row => row.id)).then(() => undefined),
  }), [loadContent, recordKey, saveContent]);
  useEffect(() => {
    const dialog = document.querySelector('[aria-label="Ads record hierarchy"]')?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.dispatchEvent(new Event("tdo:dialog-open"));
    const frame = requestAnimationFrame(() => dialog.querySelector<HTMLElement>('[aria-label="Close modal"]')?.focus());
    const keydown = (event: KeyboardEvent) => {
      const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
      if (event.defaultPrevented || dialogs.at(-1) !== dialog || dialog.querySelector('[data-dropdown-trigger][aria-expanded="true"]')) return;
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      if (event.key !== "Tab") return;
      const controls = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]')].filter(control => control.getClientRects().length > 0);
      const first = controls[0], last = controls.at(-1);
      if (first && last && (!dialog.contains(document.activeElement) || (event.shiftKey ? document.activeElement === first : document.activeElement === last))) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", keydown);
    return () => {
      cancelAnimationFrame(frame); window.removeEventListener("keydown", keydown);
      document.body.style.overflow = previousOverflow;
      window.dispatchEvent(new Event("tdo:dialog-close"));
    };
  }, [recordKey, onClose]);
  if (!node) return null;
  const index = siblings.findIndex(item => item.key === key);
  const parents: Array<{ level: MetaRecordLevel; node: HierarchyRow }> = [
    ...(level !== "campaign" && campaign ? [{ level: "campaign" as const, node: campaign }] : []),
    ...(level === "ad" && adSet ? [{ level: "adset" as const, node: adSet }] : []),
  ];
  const table = (rows: HierarchyRow[], tableLevel: MetaRecordLevel, interactive: boolean) => <div className="overflow-x-auto rounded-lg border border-dark-border">
    <ColorableTable id={`MetaRecordModal-${interactive ? tableLevel : "summary"}`} className="ads-metrics-table" retiredDefaultColors={META_LEGACY_TABLE_COLORS} canConfigure={canConfigure} colorMarkedValues>
      <table className="w-full min-w-max border-separate border-spacing-0 text-xs" aria-label={interactive ? tableLevel === "adset" ? "Campaign ad sets" : "Ad set ads" : "Selected record metrics"}>
        <thead><tr>{[labels[tableLevel], ...headers].map((label, index) => <th key={label} data-align={index === 0 ? "name" : undefined} className={PRODUCT_TABLE_HEADER_CELL}><span className={PRODUCT_TABLE_HEADER_PILL}>{label}</span></th>)}</tr></thead>
        <tbody>{rows.map(item => <tr key={item.key} className="h-[52px] text-center [&>td]:align-middle [&>td]:border-b [&>td]:border-b-dark-border/50">
          <td data-align="name" className="min-w-48 border-b border-dark-border px-3 py-2 text-left">
            <div className={tableLevel === "ad" && canPreview ? "ads-ad-name grid w-full max-w-[330px] grid-cols-[36px_minmax(0,1fr)] items-center gap-2" : "min-w-0"}>
              {tableLevel === "ad" && canPreview && <AdThumbnail src={item.thumbnail_url} />}
              {interactive
                ? <button type="button" onClick={() => onSelect({ level: tableLevel, key: item.key })} className="min-w-0 max-w-full text-dark-text hover:text-indigo-600 hover:underline dark:hover:text-indigo-300"><span data-cell-value className="ads-entity-title"><span className="block min-w-0 truncate">{item.name}</span></span></button>
                : <span data-cell-value className="ads-entity-title block min-w-0 truncate text-dark-text">{item.name}</span>}
            </div>
          </td>
          {renderCells(item, tableLevel)}
        </tr>)}</tbody>
      </table>
    </ColorableTable>
  </div>;
  return <CustomPageRecordModal key={recordKey} sourceKey="ads-meta" templateType="ads" contextLabel={labels[level]}
    recordTitle={node.name} row={row} headers={Object.keys(row).filter(field => !field.startsWith("_"))}
    readOnlyHeaders={Object.keys(row)} onClose={onClose} canEdit={writable} canConfigure={canConfigure}
    collectionStyle showTagsTab showCollectionTags tagsTabLabel="All Tags" kpiColumns={[]}
    taskStyle={validKey ? `Ads: ${recordKey}` : undefined} tabs={tabs} onTabsChange={async next => { setTabs(next); }}
    loadContent={loadContent} saveStoredContent={saveContent}
    showReachoutsTab reachoutsContent={<Suspense fallback={<p role="status" className="p-4 text-xs">Loading work…</p>}>
      <ReachOutsBody key={recordKey} customerKey={recordKey} currentUserName={signedInName()} canEdit={writable} recordStore={reachoutStore} />
    </Suspense>}
    rowPosition={index + 1} rowCount={siblings.length}
    onPreviousRow={index > 0 ? () => onSelect({ level, key: siblings[index - 1].key }) : undefined}
    onNextRow={index >= 0 && index < siblings.length - 1 ? () => onSelect({ level, key: siblings[index + 1].key }) : undefined}
    overviewContent={<div className="space-y-4 p-4 text-dark-text">
      <nav aria-label="Ads record hierarchy" className="flex flex-wrap items-center gap-2 text-xs">
        {parents.length > 0 && <button type="button" className="rounded border border-dark-border px-3 py-2 text-indigo-500" onClick={() => onSelect({ level: parents.at(-1)!.level, key: parents.at(-1)!.node.key })}>Back</button>}
        {parents.map(parent => <span key={parent.node.key} className="inline-flex items-center gap-2"><button type="button" onClick={() => onSelect({ level: parent.level, key: parent.node.key })} className="text-indigo-500 hover:underline">{parent.node.name}</button><span aria-hidden="true">/</span></span>)}
        <span aria-current="page">{node.name}</span>
      </nav>
      <p className="text-xs text-dark-text3">{start} – {end} · {currency || "Currency not reported"}</p>
      {level !== "ad" && <section className="space-y-3" aria-label={level === "campaign" ? "Campaign ad sets" : "Ad set ads"}>
        <h3 className="text-sm font-semibold">{level === "campaign" ? "Ad sets" : "Ads"}</h3>
        {loading ? <p role="status" className="text-xs text-dark-text3">Loading {level === "campaign" ? "ad sets" : "ads"}…</p>
          : error ? <p role="alert" className="text-xs text-amber-600">The ad report could not load. <button type="button" onClick={onRetry} className="underline">Retry ad report</button></p>
          : children.length ? table(children, childLevel, true) : <p className="text-xs text-dark-text3">No {level === "campaign" ? "ad sets" : "ads"} reported for this period.</p>}
      </section>}
      {level === "ad" && <section className="space-y-3"><h3 className="text-sm font-semibold">Ad performance</h3>{table([node], level, false)}</section>}
      {level === "ad" && adDetails}
    </div>} />;
}
