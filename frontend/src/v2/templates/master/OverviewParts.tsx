import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import type { Product } from "../../../types";
import type { MasterLook } from "../../../lib/masterShared";
import ProductStyleOverview from "../../../components/products/ProductStyleOverview";
import type { PopupContext } from "../../popup/Popup";
import { trendTab } from "../../popup/tabs";

/** The same product chart, variants and notes as the original Master overview. */
export function OverviewParts({ ctx, design }: { ctx: PopupContext; design?: MasterLook }) {
  const [product, setProduct] = useState<Product | null>(null);
  const [error, setError] = useState("");
  const parts = design?.popupParts;
  const isProduct = ctx.page === "products";
  const anyVisible = parts?.chart !== false || parts?.variants !== false || parts?.notes !== false;
  useEffect(() => {
    if (!isProduct || !anyVisible) return;
    let alive = true;
    setProduct(null); setError("");
    api.getProducts({ style: ctx.row.title, per_page: "1" }).then(result => {
      const found = (result as { products?: Product[] }).products?.[0];
      if (alive) { setProduct(found ?? null); if (!found) setError("No product details are available for this record."); }
    }).catch(() => { if (alive) setError("Product overview details are unavailable with the current connection or access."); });
    return () => { alive = false; };
  }, [isProduct, anyVisible, ctx.row.title]);
  if (!anyVisible) return null;
  if (isProduct) return <section data-v2-overview-parts>
    {error ? <p role="alert" className="text-[15px] text-dark-text3">{error}</p> : product ? <ProductStyleOverview
      product={product} note={ctx.row.detail?.notes ?? ""} canViewWork={false}
      onOpenMode={mode => ctx.openTab(mode === "notes" ? "details" : mode === "googleLabel" ? "labels" : mode)}
      visibleSections={{ chart: parts?.chart !== false, variants: parts?.variants !== false, notes: parts?.notes !== false, performance: false, price: false, publishChannels: false, tags: false, googleLabel: false, workSummary: false }}
    /> : <p className="text-[15px] text-dark-text3">Loading product details...</p>}
  </section>;
  return <div className="space-y-4" data-v2-overview-parts>
    {parts?.chart !== false && <section><h3 className="mb-2 font-semibold">Activity chart</h3>{trendTab.render(ctx)}</section>}
    {parts?.notes !== false && <section><h3 className="mb-2 font-semibold">Notes</h3><p className="whitespace-pre-wrap text-[15px]">{ctx.row.detail?.notes || String(ctx.row.fields.notes || "No notes on this record.")}</p></section>}
  </div>;
}
