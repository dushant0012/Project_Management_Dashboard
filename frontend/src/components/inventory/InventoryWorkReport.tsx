import { InventoryWorkspaceSkeleton } from "../loading/SopWorkspaceSkeletons";
import { InventoryTable } from "./InventoryTable";
import { useEffect, useRef, useState } from "react";
import { inventoryApi } from "../../lib/inventoryWorkspaceApi";
import { tableClass, Empty, Pager } from "./presentation";
import { ArrowUpRight, Info, Link2, Package } from "lucide-react";

type IssueReport = Awaited<ReturnType<typeof inventoryApi.report>> & {
  in_progress?: number | null;
  status_counts?: Record<string, number | null> | null;
};

export function InventoryWorkReport({pageId, revision, onItem}: {pageId: string; revision: number; onItem: (id: string) => void}) {
  const [candidates, setCandidates] = useState<Awaited<ReturnType<typeof inventoryApi.sharedCandidates>>["items"]>([]);
  const [report, setReport] = useState<IssueReport>();
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [reportLoading, setReportLoading] = useState(true);
  const [error, setError] = useState("");
  const [reportError, setReportError] = useState("");
  const tableShell = useRef<HTMLDivElement>(null);
  useEffect(() => { setPage(1); }, [pageId]);
  useEffect(() => {
    let active = true; setError(""); setLoading(true);
    inventoryApi.sharedCandidates(pageId).then(result => {
      if (active) {
        setCandidates(result.items);
        setPage(current => Math.max(1, Math.min(current, Math.ceil(result.items.length / 100))));
      }
    }).catch(err => { if (active) setError(err.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [pageId, revision]);
  useEffect(() => {
    let active = true; setReportError(""); setReportLoading(true);
    inventoryApi.report(pageId).then(result => { if (active) setReport(result); })
      .catch(err => { if (active) setReportError(err instanceof Error ? err.message : "Could not load issue summary"); })
      .finally(() => { if (active) setReportLoading(false); });
    return () => { active = false; };
  }, [pageId, revision]);
  const visible = candidates.slice((page - 1) * 100, page * 100);
  const reportedInProgress = report?.in_progress ?? report?.status_counts?.["In progress"] ?? report?.status_counts?.in_progress;
  const issueCards = [
    { label: "Issues open", value: report?.open },
    reportedInProgress == null ? { label: "Unassigned", value: report?.unassigned } : { label: "In progress", value: reportedInProgress },
    { label: "Verified", value: report?.status_counts?.Verified ?? report?.resolved },
  ];
  if (loading && !candidates.length && !error) return <InventoryWorkspaceSkeleton />;
  return <div className="inventory-work-report">
    <section aria-labelledby="inventory-work-report-heading" aria-busy={reportLoading} className="rounded-lg border border-dark-border bg-dark-bg p-3">
      <h3 id="inventory-work-report-heading" className="mb-2 text-[11px] font-bold uppercase tracking-wide">Work report</h3>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{issueCards.map(card => <div key={card.label} className="rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2.5">
        <span className="block text-[10px] uppercase tracking-wide text-dark-text3">{card.label}</span>
        <strong className="mt-0.5 block text-xl font-semibold tabular-nums">{card.value == null ? "—" : card.value.toLocaleString()}</strong>
      </div>)}</div>
      {reportLoading && <span role="status" className="sr-only">Loading issue summary</span>}
      {reportError && <p role="alert" className="mt-2 text-xs text-red-600">{reportError}. Shared stock review is still available.</p>}
    </section>
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    <section className="inventory-mapping-review" aria-label="Shared TDO and KOS stock mapping review">
      <div className="inventory-mapping-heading">
        <div className="inventory-mapping-heading-title"><span className="inventory-mapping-symbol"><Link2 size={16} aria-hidden="true" /></span><div><h3>Shared stock review<span>TDO / KOS</span></h3><p>{candidates.length.toLocaleString()} KOS variants need a verified primary stock record.</p></div></div>
      </div>
      <div className="inventory-mapping-note"><Info size={12} aria-hidden="true" /><span>Linked listings share the TDO quantity and are counted once.</span><span className="inventory-mapping-count">{visible.length} shown</span></div>
      <div ref={tableShell} className="inventory-mapping-table-shell"><InventoryTable view="report" className={`${tableClass} inventory-mapping-table`}>
        <thead><tr><th>Style / SKU</th><th>Size / color</th><th>Review</th></tr></thead>
        <tbody>{visible.map(candidate => <tr key={candidate.item_id} data-record-id={candidate.item_id}>
          <td><div className="inventory-mapping-identity"><span className="inventory-mapping-variant-icon" aria-hidden="true"><Package size={14} /></span><div><button type="button" className="inventory-mapping-item" onClick={() => onItem(candidate.item_id)}>{candidate.style || candidate.sku || "Open item"}<ArrowUpRight size={12} aria-hidden="true" /></button><p className="inventory-mapping-sku">{candidate.sku}</p></div></div></td>
          <td><div className="inventory-mapping-options">{([["Size", candidate.size], ["Color", candidate.color]] as const).map(([label, value]) => <span key={label} data-unconfirmed={!value || undefined} data-inventory-tooltip={!value ? `${label} is unconfirmed. Review the product option mapping.` : value}>
            <small>{label}</small><span>{value || <><span className="sr-only">Unconfirmed</span><span aria-hidden="true">—</span></>}</span>
          </span>)}</div></td>
          <td><div className="inventory-mapping-reason"><button type="button" onClick={() => onItem(candidate.item_id)} aria-label={`Review mapping for ${candidate.style || candidate.sku || candidate.item_id}`}>Review mapping<ArrowUpRight size={12} aria-hidden="true" /></button><span data-inventory-tooltip={candidate.reason}>{candidate.reason}</span></div></td>
        </tr>)}</tbody>
      </InventoryTable>{!candidates.length && !loading && !error && <Empty>No shared-stock mappings need review.</Empty>}</div>
      <Pager page={page} total={candidates.length} size={100} onChange={next => { setPage(next); tableShell.current?.scrollTo({ top: 0 }); }} />
    </section>
  </div>;
}
