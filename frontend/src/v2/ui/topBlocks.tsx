/**
 * Optional blocks at the top of a page (finding cards, headline numbers, the
 * extra block under them, and the Plan's goal and numbers). Every page starts
 * clean: a block shows only when it is switched on for that page in the AI
 * master template, which keeps the choice in one place for every page.
 */
import { useState } from "react";
import { LayoutTemplate } from "lucide-react";
import { useGetMasterLookQuery, useSaveMasterLookMutation } from "../api/v2Api";
import type { PageLook } from "../types";

export type TopBlock = "lists" | "stats" | "banner" | "plan";

export const TOP_BLOCKS: { key: TopBlock; label: string; hint: string }[] = [
  { key: "lists", label: "Finding cards", hint: "The coloured cards at the top (e.g. Gone quiet, Running out)" },
  { key: "stats", label: "Numbers", hint: "The row of headline numbers" },
  { key: "banner", label: "Extra block", hint: "The big block under the numbers (e.g. Why sales moved, the scorecard)" },
  { key: "plan", label: "Plan goal & numbers", hint: "The goal, team and number cards on the Plan tab" },
];

/** The pages that use a template, with the template they use. */
export const TEMPLATE_PAGES: { key: string; label: string; template: "master" | "audit" }[] = [
  { key: "sales", label: "Sales", template: "master" },
  { key: "products", label: "Products", template: "master" },
  { key: "wholesale", label: "Wholesale", template: "master" },
  { key: "content", label: "Content", template: "master" },
  { key: "bookkeeping", label: "Bookkeeping", template: "master" },
  { key: "orders", label: "Orders", template: "master" },
  { key: "customer-service", label: "Customer Service", template: "audit" },
  { key: "seo", label: "SEO", template: "audit" },
  { key: "email-marketing", label: "Email Marketing", template: "master" },
  { key: "ads", label: "Ads", template: "audit" },
  { key: "dev", label: "Dev", template: "audit" },
];

export const TEMPLATE_NAME = { master: "AI master template", audit: "AI audit template" } as const;

/** Is this optional block switched on for the page? Off by default. */
export function useTopBlocks(page: string): (block: TopBlock) => boolean {
  const { data } = useGetMasterLookQuery();
  const on = data?.topBlocks?.[page] ?? [];
  return (block) => on.includes(block);
}

/** One place to choose the top blocks for every page. Saved for everyone. */
export function TopBlocksPanel({ canEdit }: { canEdit: boolean }) {
  const { data } = useGetMasterLookQuery();
  const [save, { isLoading }] = useSaveMasterLookMutation();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const current = data?.topBlocks ?? {};
  const toggle = async (page: string, block: TopBlock) => {
    const list = current[page] ?? [];
    const next = { ...current, [page]: list.includes(block) ? list.filter((b) => b !== block) : [...list, block] };
    const { _updated_at, _updated_by, ...rest } = (data ?? {}) as PageLook;
    setError("");
    try {
      await save({ ...rest, topBlocks: next }).unwrap();
    } catch {
      setError("Could not save. Please try again.");
    }
  };
  return (
    <div className="rounded-xl border border-dark-border bg-dark-bg2">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-4 py-3 text-left">
        <LayoutTemplate size={16} className="text-dark-text3" />
        <span className="text-[15px] font-semibold text-dark-text">Top blocks</span>
        <span className="text-[15px] text-dark-text3">Pages start clean. Switch a block on to show it at the top of that page.</span>
        <span className="ml-auto text-[15px] font-semibold text-dark-accent">{open ? "Hide" : "Choose"}</span>
      </button>
      {open && (
        <div className="overflow-x-auto border-t border-dark-border">
          <table className="w-full text-[15px]">
            <thead className="bg-dark-bg">
              <tr>
                <th className="px-4 py-2 text-left text-[13px] font-semibold uppercase tracking-wide text-dark-text3">Page</th>
                {TOP_BLOCKS.map((b) => (
                  <th key={b.key} title={b.hint} className="px-3 py-2 text-center text-[13px] font-semibold uppercase tracking-wide text-dark-text3">{b.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {TEMPLATE_PAGES.map((p) => (
                <tr key={p.key} className="border-t border-dark-border/70">
                  <td className="px-4 py-2 text-dark-text">
                    {p.label} <span className="text-[13px] text-dark-text3">· {TEMPLATE_NAME[p.template]}</span>
                  </td>
                  {TOP_BLOCKS.map((b) => (
                    <td key={b.key} className="px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        aria-label={`${b.label} on ${p.label}`}
                        disabled={!canEdit || isLoading}
                        checked={(current[p.key] ?? []).includes(b.key)}
                        onChange={() => void toggle(p.key, b.key)}
                        className="accent-indigo-500"
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {error && <p role="alert" className="px-4 py-2 text-[15px] text-red-500">{error}</p>}
          {!canEdit && <p className="px-4 py-2 text-[15px] text-dark-text3">Ask someone who can edit Products to change these.</p>}
        </div>
      )}
    </div>
  );
}
