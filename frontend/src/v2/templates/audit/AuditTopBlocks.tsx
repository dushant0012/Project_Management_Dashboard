/**
 * Top blocks for the pages that use the AI audit template (SEO, Customer Service, Ads): finding cards, headline
 * numbers and the extra block. Chosen here, saved with the audit template's own look, so the AI master template's
 * choices are never touched. A page with no choice here yet keeps what it had in the AI master template's list.
 */
import { LayoutTemplate } from "lucide-react";
import { useState } from "react";
import { useGetLookQuery, useSaveLookMutation } from "../../api/v2Api";
import { TOP_BLOCKS, type TopBlock } from "../../ui/topBlocks";

const AUDIT_BLOCKS = TOP_BLOCKS.filter((b) => b.key !== "plan");
const PAGES = [
  { key: "customer-service", label: "Customer Service" },
  { key: "seo", label: "SEO" },
  { key: "ads", label: "Ads" },
];

/** Is this optional block on for the page? `fallback` is the AI master template's answer, used until the audit template has a choice for the page. */
export function useAuditTopBlocks(page: string, enabled: boolean, fallback: (b: TopBlock) => boolean): (b: TopBlock) => boolean {
  const { data } = useGetLookQuery("audit-template", { skip: !enabled });
  const own = data?.topBlocks?.[page];
  return (b) => (own ? own.includes(b) : fallback(b));
}

export function AuditTopBlocksPanel({ canEdit }: { canEdit: boolean }) {
  const { data } = useGetLookQuery("audit-template");
  const [save, { isLoading }] = useSaveLookMutation();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const current = data?.topBlocks ?? {};
  const toggle = async (page: string, block: TopBlock) => {
    const list = current[page] ?? [];
    const next = { ...current, [page]: list.includes(block) ? list.filter((b) => b !== block) : [...list, block] };
    const { _updated_at, _updated_by, ...rest } = data ?? {};
    setError("");
    try { await save({ page: "audit-template", data: { ...rest, topBlocks: next } }).unwrap(); }
    catch { setError("Could not save. Please try again."); }
  };
  return (
    <div className="relative mb-1 shrink-0">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Pages start clean. Switch a block on to show it at the top of that page." className="inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] font-semibold text-dark-text hover:border-dark-border2">
        <LayoutTemplate size={15} className="text-dark-text3" />
        Top blocks
        <span className="text-dark-accent">{open ? "Hide" : "Choose"}</span>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-2 w-[min(640px,90vw)] overflow-x-auto rounded-xl border border-dark-border bg-dark-bg2 shadow-xl">
          <p className="px-4 pt-3 text-[15px] text-dark-text3">Pages start clean. Switch a block on to show it at the top of that page.</p>
          <table className="w-full text-[15px]">
            <thead className="bg-dark-bg">
              <tr>
                <th className="px-4 py-2 text-left text-[13px] font-semibold uppercase tracking-wide text-dark-text3">Page</th>
                {AUDIT_BLOCKS.map((b) => <th key={b.key} title={b.hint} className="px-3 py-2 text-center text-[13px] font-semibold uppercase tracking-wide text-dark-text3">{b.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {PAGES.map((p) => (
                <tr key={p.key} className="border-t border-dark-border/70">
                  <td className="px-4 py-2 text-dark-text">{p.label} <span className="text-[13px] text-dark-text3">· AI audit template</span></td>
                  {AUDIT_BLOCKS.map((b) => (
                    <td key={b.key} className="px-3 py-2 text-center">
                      <input type="checkbox" aria-label={`${b.label} on ${p.label}`} disabled={!canEdit || isLoading} checked={(current[p.key] ?? []).includes(b.key)} onChange={() => void toggle(p.key, b.key)} className="accent-indigo-500" />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {error && <p role="alert" className="px-4 py-2 text-[15px] text-red-500">{error}</p>}
          {!canEdit && <p className="px-4 py-2 text-[15px] text-dark-text3">Ask someone who can edit these pages to change this.</p>}
        </div>
      )}
    </div>
  );
}
