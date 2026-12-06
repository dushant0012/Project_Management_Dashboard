/**
 * The product pop-up's "Stores" block: every store side by side — status,
 * price, compare-at, discount — with links to the store page and Shopify
 * admin, and the actions that push one change to all stores.
 */
import { ExternalLink, Send, Store as StoreIcon, Tag } from "lucide-react";
import type { StoreDetail, TreeRow } from "../../types";
import { formatValue } from "../../ui/format";
import { colorPill } from "../../ui/look";

const STATUS_COLOR: Record<string, string> = { active: "#16a34a", published: "#16a34a", draft: "#d97706", archived: "#64748b" };

export function StoresPanel({ row, pushEnabled }: { row: TreeRow; pushEnabled: boolean }) {
  const stores = Object.entries(row.detail?.stores ?? {});
  const tags = (row.detail?.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  const wholesale = stores.filter(([k, s]) => ["wdo", "kos", "im"].includes(k) && s.price).map(([, s]) => s.price);
  const mismatch = new Set(wholesale.map((p) => p!.toFixed(2))).size > 1;

  return (
    <div className="space-y-4">
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
        <h3 className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 text-[13px] font-bold text-slate-900 dark:border-dark-border dark:text-dark-text">
          <StoreIcon size={14} className="text-indigo-500" /> Stores
          <span className="ml-auto flex gap-2">
            <PushButton label="Push price to all stores" enabled={pushEnabled} />
            <PushButton label="Push status" enabled={pushEnabled} />
          </span>
        </h3>
        <div className="grid grid-cols-2 gap-px bg-slate-200 dark:bg-dark-border sm:grid-cols-3 lg:grid-cols-5">
          {stores.map(([key, s]) => (
            <StoreCard key={key} s={s} wholesaleMismatch={mismatch && ["wdo", "kos", "im"].includes(key) && Boolean(s.price)} />
          ))}
        </div>
      </section>

      {tags.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
          <h3 className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 text-[13px] font-bold text-slate-900 dark:border-dark-border dark:text-dark-text">
            <Tag size={14} className="text-indigo-500" /> Tags <span className="font-normal text-dark-text3">({tags.length})</span>
            <span className="ml-auto">
              <PushButton label="Push tags to all stores" enabled={pushEnabled} />
            </span>
          </h3>
          <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto p-3">
            {tags.map((t) => (
              <span key={t} className="rounded-md bg-dark-bg3 px-2 py-0.5 text-[15px] text-dark-text2">
                {t}
              </span>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function StoreCard({ s, wholesaleMismatch }: { s: StoreDetail; wholesaleMismatch: boolean }) {
  const status = s.status || "not listed";
  const color = STATUS_COLOR[s.status];
  const discount = s.price && s.compare_at && s.compare_at > s.price ? Math.round((1 - s.price / s.compare_at) * 100) : null;
  return (
    <div className={`bg-white p-3 dark:bg-dark-bg2 ${s.status ? "" : "opacity-60"}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[15px] font-bold text-dark-text">{s.label}</span>
        <span className="rounded-full px-2 py-0.5 text-[13px] font-bold capitalize" style={color ? colorPill(color) : undefined}>
          {status}
        </span>
      </div>
      <div className={`mt-2 text-[20px] font-bold tabular-nums ${wholesaleMismatch ? "text-amber-600 dark:text-amber-400" : "text-dark-text"}`} title={wholesaleMismatch ? "Different from the other wholesale stores" : undefined}>
        {s.price !== null ? formatValue("currency", s.price) : "–"}
      </div>
      <div className="h-4 text-[13px] text-dark-text3">
        {s.compare_at ? (
          <>
            <span className="line-through">{formatValue("currency", s.compare_at)}</span>
            {discount !== null && <span className="ml-1 font-semibold text-emerald-600 dark:text-emerald-400">−{discount}%</span>}
          </>
        ) : (
          s.status && "No compare-at"
        )}
      </div>
      <div className="mt-2 flex gap-2 text-[13px] font-semibold">
        {s.url && (
          <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-indigo-600 hover:underline dark:text-indigo-300">
            Store <ExternalLink size={10} />
          </a>
        )}
        {s.admin && (
          <a href={s.admin} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-indigo-600 hover:underline dark:text-indigo-300">
            Admin <ExternalLink size={10} />
          </a>
        )}
      </div>
    </div>
  );
}

function PushButton({ label, enabled }: { label: string; enabled: boolean }) {
  return (
    <button
      type="button"
      disabled={!enabled}
      className="tm-btn ghost disabled:cursor-not-allowed disabled:opacity-50"
      title={enabled ? label : "Pushing to Shopify is switched off on this computer. It turns on when the page goes live."}
    >
      <Send size={12} /> {label}
    </button>
  );
}
