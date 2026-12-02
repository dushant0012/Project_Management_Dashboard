import { useEffect, useState } from "react";
import { Package, RefreshCw, ShoppingBag } from "lucide-react";
import { api } from "../../lib/api";
import { SkBlock } from "../ui/SkeletonPrimitives";

type StoreConnections = Awaited<ReturnType<typeof api.getProductConnectedStores>>;

export default function ConnectedStoresCard() {
  const [data, setData] = useState<StoreConnections | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);
    api.getProductConnectedStores()
      .then(result => { if (active) setData(result); })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refresh]);

  return <section className="card border-dark-border" aria-label="Connected stores" aria-busy={loading}>
    <div className="mb-4 flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-500"><ShoppingBag size={17} /></div>
        <div>
          <div className="flex items-center gap-2"><h3 className="text-sm font-semibold text-dark-text">Connected stores</h3>
            {data && <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[11px] font-bold text-indigo-600 dark:text-indigo-300">{data.total}</span>}
          </div>
          <p className="mt-0.5 text-[11px] text-dark-text3">Store accounts configured for product sync and pushes.</p>
        </div>
      </div>
      <button type="button" className="btn-secondary" disabled={loading} aria-label="Refresh connected stores" title="Refresh connected stores" onClick={() => setRefresh(value => value + 1)}><RefreshCw size={13} /></button>
    </div>
    {loading && !data ? <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">{Array.from({ length: 6 }, (_, index) => <SkBlock key={index} width="100%" height={64} />)}</div>
      : data && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data.stores.map(store => <div key={store.id} className="flex items-center gap-3 rounded-lg border border-dark-border bg-dark-bg/40 px-3 py-3">
          <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${store.platform === "Shopify" ? "bg-emerald-500/10 text-emerald-600" : "bg-amber-500/10 text-amber-600"}`}>
            {store.platform === "Shopify" ? <ShoppingBag size={15} /> : <Package size={15} />}
          </div>
          <div className="min-w-0 flex-1"><div className="text-xs font-semibold text-dark-text">{store.name}</div><p className="mt-0.5 truncate text-[10px] text-dark-text3" title={store.domain || store.platform}>{store.domain || store.platform}</p></div>
          <span className="rounded-full bg-emerald-500/10 px-2 py-1 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300" title="Account configured; live API health is not checked here">Configured</span>
        </div>)}
        {data.total === 0 && <p className="text-xs text-dark-text3">No store accounts configured.</p>}
      </div>}
    {error && <p role="alert" className="mt-3 text-xs text-red-500">Could not refresh connected stores. <button type="button" className="underline" onClick={() => setRefresh(value => value + 1)}>Retry</button></p>}
  </section>;
}
