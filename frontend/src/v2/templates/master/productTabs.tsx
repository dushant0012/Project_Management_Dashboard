/**
 * Product pop-up tabs: Tags (the existing tag area, unchanged), Google labels,
 * Sync (what each store really has) and Price (prices, cost, markup).
 */
import { AlertTriangle, CheckCircle2, Circle, ExternalLink, MinusCircle } from "lucide-react";
import { ProductTaggingPanel } from "../../../components/products/ProductTaggingPanel";
import type { PopupTab } from "../../popup/Popup";
import type { TreeRow } from "../../types";
import { formatValue } from "../../ui/format";

const STORE_KEYS = [
  ["tdo", "TDO"],
  ["wdo", "WDO"],
  ["kos", "KOS"],
  ["im", "IM"],
] as const;

/** The row shape the existing tag panel reads. */
function tagPanelRow(row: TreeRow): Record<string, string> {
  const d = row.detail ?? {};
  const out: Record<string, string> = { _row_id: row.title, "Style Number": row.title, Vendor: String(row.fields.vendor ?? ""), Tags: d.tags ?? "" };
  for (const [k, label] of STORE_KEYS) {
    out[`${label} Product ID`] = d.stores?.[k]?.id ?? "";
    out[`${label} Admin URL`] = d.stores?.[k]?.admin ?? "";
  }
  out["Google Label 0"] = d.label ?? "";
  for (let i = 1; i < 5; i++) out[`Google Label ${i}`] = "";
  return out;
}

export const tagsTab: PopupTab = {
  key: "tags",
  label: "Tags",
  badge: ({ row }) => (row.detail?.tags ? row.detail.tags.split(",").filter((t) => t.trim()).length : undefined),
  render: ({ row }) => <ProductTaggingPanel key={row.id} row={tagPanelRow(row)} />,
};

const card = "overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2";
const head = "border-b border-slate-200 px-4 py-2.5 text-[13px] font-bold text-slate-900 dark:border-dark-border dark:text-dark-text";

export const labelsTab: PopupTab = {
  key: "labels",
  label: "Google labels",
  render: ({ row }) => (
    <div className="space-y-4">
      <section className={card}>
        <h3 className={head}>Custom labels (Google feed for ads)</h3>
        <dl className="divide-y divide-dark-border/70">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center justify-between px-4 py-2 text-[15px]">
              <dt className="text-dark-text3">Custom label {i}</dt>
              <dd className="font-medium text-dark-text">{i === 0 && row.detail?.label ? row.detail.label : <span className="text-dark-text3">–</span>}</dd>
            </div>
          ))}
        </dl>
        <p className="border-t border-dark-border/70 px-4 py-2 text-[15px] text-dark-text3">Change labels in the Tags tab → “Google Label”, then push.</p>
      </section>
      <section className={card}>
        <h3 className={head}>Google Merchant Center</h3>
        <p className="px-4 py-3 text-[15px] text-dark-text3">No Merchant Center errors on file for this style on this computer. When the Merchant Center sync runs, its errors show here and as findings on the Overview.</p>
      </section>
    </div>
  ),
};

export const syncTab: PopupTab = {
  key: "sync",
  label: "Sync",
  badge: ({ row }) => {
    const s = row.detail?.sync;
    if (!s) return undefined;
    const bad = Object.values(s).filter((x) => x.listed && (x.price_ok === false || x.issues.length || x.stock === null)).length;
    return bad || undefined;
  },
  render: ({ row }) => {
    const stores = row.detail?.stores ?? {};
    const sync = row.detail?.sync ?? {};
    return (
      <section className={card}>
        <h3 className={head}>Is it the same everywhere?</h3>
        <table className="w-full text-[15px]">
          <thead className="bg-dark-bg">
            <tr>
              {["Store", "Listed", "Price here", "Price in the store", "Stock", "Issues"].map((h) => (
                <th key={h} className="px-4 py-2 text-left text-[13px] font-semibold uppercase tracking-wide text-dark-text3">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Object.entries(stores).map(([k, st]) => {
              const s = sync[k];
              const live = s?.live_price ? (Number(s.live_price[0]) === Number(s.live_price[1]) ? formatValue("currency", Number(s.live_price[0])) : `${formatValue("currency", Number(s.live_price[0]))} – ${formatValue("currency", Number(s.live_price[1]))}`) : "–";
              return (
                <tr key={k} className="border-t border-dark-border/70 align-top">
                  <td className="px-4 py-2.5 font-semibold text-dark-text">
                    {st.label}
                    {st.admin && (
                      <a href={st.admin} target="_blank" rel="noreferrer" className="ml-1 inline-flex text-dark-text3 hover:text-indigo-500" title="Open in admin">
                        <ExternalLink size={11} />
                      </a>
                    )}
                  </td>
                  <td className="px-4 py-2.5">{st.status ? <Ok text={st.status} /> : <Missing text="Not listed" />}</td>
                  <td className="px-4 py-2.5 tabular-nums text-dark-text2">{formatValue("currency", st.price)}</td>
                  <td className="px-4 py-2.5 tabular-nums">{s?.price_ok === false ? <Warn text={`${live} (${s.live_price && Number(s.live_price[0]) !== Number(s.live_price[1]) ? "variants differ" : "doesn't match"})`} /> : <span className="text-dark-text2">{live}</span>}</td>
                  <td className="px-4 py-2.5 tabular-nums text-dark-text2">{s?.stock ?? "–"}</td>
                  <td className="px-4 py-2.5 text-[15px]">{s?.issues.length ? s.issues.map((i) => <div key={i} className="text-amber-700 dark:text-amber-300">• {i}</div>) : <span className="text-dark-text3">–</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    );
  },
};

export const priceTab: PopupTab = {
  key: "price",
  label: "Price",
  render: ({ row }) => {
    const f = row.fields;
    const cost = typeof f.cost === "number" ? f.cost : null;
    const stores = Object.entries(row.detail?.stores ?? {}).filter(([, s]) => s.status);
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Kpi label="Retail (TDO)" value={formatValue("currency", f.tdo_price)} />
          <Kpi label="Wholesale" value={formatValue("currency", f.wholesale_price)} />
          <Kpi label="Cost" value={cost !== null ? formatValue("currency", cost) : "–"} />
          <Kpi label="Retail × / Wholesale ×" value={cost ? `${f.retail_x ?? "–"}× / ${f.wholesale_x ?? "–"}×` : "–"} />
        </div>
        <section className={card}>
          <h3 className={head}>Every store</h3>
          <table className="w-full text-[15px]">
            <thead className="bg-dark-bg">
              <tr>
                {["Store", "Price", "Compare at", "Discount", "Profit per unit", "Markup"].map((h) => (
                  <th key={h} className="px-4 py-2 text-left text-[13px] font-semibold uppercase tracking-wide text-dark-text3">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {stores.map(([k, s]) => (
                <tr key={k} className="border-t border-dark-border/70">
                  <td className="px-4 py-2 font-semibold text-dark-text">{s.label}</td>
                  <td className="px-4 py-2 tabular-nums">{formatValue("currency", s.price)}</td>
                  <td className="px-4 py-2 tabular-nums text-dark-text3">{formatValue("currency", s.compare_at)}</td>
                  <td className="px-4 py-2 tabular-nums">{s.price && s.compare_at && s.compare_at > s.price ? `−${Math.round((1 - s.price / s.compare_at) * 100)}%` : "–"}</td>
                  <td className="px-4 py-2 tabular-nums">{cost && s.price ? formatValue("currency", s.price - cost) : "–"}</td>
                  <td className="px-4 py-2 tabular-nums">{cost && s.price ? `${(s.price / cost).toFixed(1)}×` : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-dark-border/70 px-4 py-2 text-[15px] text-dark-text3">Change the retail or wholesale price by clicking it in the table; changes wait in the push list at the top.</p>
        </section>
      </div>
    );
  },
};

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <article className="rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 dark:border-dark-border dark:bg-dark-bg3">
      <div className="text-[13px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">{label}</div>
      <div className="mt-2 text-[20px] font-bold tabular-nums text-dark-text">{value}</div>
    </article>
  );
}

const Ok = ({ text }: { text: string }) => (
  <span className="inline-flex items-center gap-1 capitalize text-emerald-700 dark:text-emerald-300">
    <CheckCircle2 size={13} /> {text}
  </span>
);
const Warn = ({ text }: { text: string }) => (
  <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
    <AlertTriangle size={13} /> {text}
  </span>
);
const Missing = ({ text }: { text: string }) => (
  <span className="inline-flex items-center gap-1 text-dark-text3">
    <MinusCircle size={13} /> {text}
  </span>
);

/** Launch: is this style set up to sell, and how is it doing against its vendor's usual? */
export const launchTab: PopupTab = {
  key: "launch",
  label: "Launch",
  badge: ({ row }) => (row.detail?.launch ? `${row.detail.launch.done}/${row.detail.launch.checks.length}` : undefined),
  render: ({ row }) => {
    const l = row.detail?.launch;
    if (!l) return null;
    const pct = Math.round((l.done / l.checks.length) * 100);
    const versus = (mine: number, usual: number) => (usual ? `${mine >= usual ? "+" : ""}${Math.round((mine / usual - 1) * 100)}% vs this vendor's usual (${usual.toLocaleString()})` : "no comparison yet");
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Kpi label="Ready to sell" value={`${pct}%`} />
          <article className="rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 dark:border-dark-border dark:bg-dark-bg3">
            <div className="text-[13px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Views</div>
            <div className="mt-2 text-[20px] font-bold tabular-nums text-dark-text">{l.views.toLocaleString()}</div>
            <div className="text-[13px] text-dark-text3">{versus(l.views, l.vendor_views)}</div>
          </article>
          <article className="rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 dark:border-dark-border dark:bg-dark-bg3">
            <div className="text-[13px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Sold</div>
            <div className="mt-2 text-[20px] font-bold tabular-nums text-dark-text">{l.sold.toLocaleString()}</div>
            <div className="text-[13px] text-dark-text3">{versus(l.sold, l.vendor_sold)}</div>
          </article>
        </div>
        <section className={card}>
          <h3 className={head}>
            Launch checklist · {l.done} of {l.checks.length} done{l.listed ? ` · listed ${l.listed}` : ""}
          </h3>
          <div className="h-1.5 bg-dark-bg3">
            <div className={`h-full ${pct === 100 ? "bg-emerald-500" : "bg-indigo-500"}`} style={{ width: `${pct}%` }} />
          </div>
          <ul className="divide-y divide-dark-border/70">
            {l.checks.map((c) => (
              <li key={c.label} className="flex items-center gap-2.5 px-4 py-2.5 text-[15px]">
                {c.done ? <CheckCircle2 size={16} className="shrink-0 text-emerald-500" /> : <Circle size={16} className="shrink-0 text-red-400" />}
                <span className={c.done ? "text-dark-text2" : "font-medium text-dark-text"}>{c.label}</span>
                {!c.done && <span className="ml-auto text-[13px] font-semibold text-red-500">To do</span>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    );
  },
};
