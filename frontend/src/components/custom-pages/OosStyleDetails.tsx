import ColorableTable from "../table/ColorableTable";
import { useEffect, useMemo, useState } from "react";
import { formatTemplateDate } from "../../lib/dates";
import { api } from "../../lib/api";
import { PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";
import { OOS_BADGE, isRecentOosDate, isZeroInventory, oosStatusBadge } from "./oosTemplateCell";

type OosItem = {
  SKU: string;
  Color: string;
  Size: string;
  "Order #": string;
  "Order Date": string;
  "Date Reported": string;
  Qty: string;
  Status: string;
  Inventory: string;
};

export function OosStyleDetails({ pageId, row }: { pageId: string; row: Record<string, string> }) {
  const style = (row["Style #"] || row.Style || "").trim();
  const inventory = (row.Stock || row.Inventory || "").trim();
  const ordered = (row.Ordered || row.Qty || "").trim();
  const reported = (row.Reported || row["Date Reported"] || "").trim();
  const image = (row.Image || "").trim();
  const imageSrc = image.startsWith("www.") ? `https://${image}` : image;
  const [items, setItems] = useState<OosItem[]>([]);
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [savedAt, setSavedAt] = useState("");

  useEffect(() => {
    if (!style) {
      setItems([]);
      setNote("");
      setLoading(false);
      setLoadError("This row does not include a style number.");
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    api.customPageOos.getStyle(pageId, style)
      .then(result => {
        if (cancelled) return;
        setItems(result.items || []);
        setNote(result.note || "");
      })
      .catch(reason => {
        if (!cancelled) setLoadError(reason?.message || "Could not load reported SKUs.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [pageId, style]);

  const colors = useMemo(() => Array.from(new Set(items.map(item => item.Color).filter(Boolean))), [items]);
  const zeroInventory = isZeroInventory(inventory);

  const saveNote = async () => {
    setSaving(true);
    setSaveError("");
    try {
      const saved = await api.customPageOos.saveNote(pageId, style, note);
      setSavedAt(saved.updated_at);
    } catch (reason: any) {
      setSaveError(reason?.message || "The note could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="rounded-lg border border-dark-border bg-dark-bg2 p-4">
        <div className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">Product detail</div>
        <div className="mt-2 flex flex-wrap items-start gap-4">
          {imageSrc ? (
            <img src={imageSrc} alt={`Style ${style}`} className="h-14 w-12 rounded border border-dark-border bg-dark-bg3 object-cover" />
          ) : (
            <div className="grid h-14 w-12 place-items-center rounded border border-dark-border bg-dark-bg3 text-center text-[9px] text-dark-text3">No image</div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xs font-bold text-dark-text">{style || "Style"}</h2>
              {row.Status && <span className={oosStatusBadge(row.Status)}>{row.Status}</span>}
              {zeroInventory && <span className={OOS_BADGE.zero}>Zero inventory</span>}
              {row.Vendor && <span className={OOS_BADGE.vendor}>{row.Vendor}</span>}
              {isRecentOosDate(reported) && <span className={OOS_BADGE.recent}>Reported ≤7d</span>}
            </div>
            <p className="mt-1 text-[11px] text-dark-text3">Last reported {formatTemplateDate(reported) || "—"} · Inventory {inventory || "—"}</p>
            {colors.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {colors.map(color => <span key={color} className={OOS_BADGE.color}>{color}</span>)}
              </div>
            )}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <section className="rounded-lg border border-dark-border bg-dark-bg2 p-4">
          <div className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">Qty</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-dark-text">{ordered || "—"}</div>
        </section>
        <section className="rounded-lg border border-dark-border bg-dark-bg2 p-4">
          <div className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">Inventory</div>
          <div className={`mt-1 text-xl font-bold tabular-nums ${zeroInventory ? "text-red-600 dark:text-red-300" : "text-dark-text"}`}>{inventory || "—"}</div>
        </section>
      </div>

      <section className="rounded-lg border border-dark-border bg-dark-bg2 p-4">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">Reported SKUs</h3>
          <span className="text-[10px] text-dark-text3">{items.length} row{items.length === 1 ? "" : "s"}</span>
        </div>
        {loadError ? (
          <div role="alert" className="rounded-md border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[11px] text-rose-600 dark:text-rose-300">{loadError}</div>
        ) : loading ? (
          <div className="rounded-md border border-dark-border bg-dark-bg2 px-4 py-8 text-center text-[11px] text-dark-text3">Loading reported SKUs…</div>
        ) : (
          <div className="oos-style-items overflow-x-auto rounded-lg border border-dark-border">
            <ColorableTable id="custom-pages-OosStyleDetails-1"><table className="w-full min-w-[800px] border-collapse text-left">
              <thead>
                <tr className="border-b-2 border-dark-border bg-dark-bg2 text-[10px] font-semibold text-dark-text3">
                  {["SKU", "Color", "Size", "Order #", "Order Date", "Date Reported", "Qty", "Status", "Inventory"].map(header => (
                    <th key={header} className="px-2 py-2.5"><span className={PRODUCT_TABLE_HEADER_PILL}>{header}</span></th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((item, index) => (
                  <tr key={`${item.SKU}-${item["Order #"]}-${index}`} className="border-b border-dark-border/50 last:border-0 h-10">
                    <td className="px-2 py-2">{item.SKU ? <span className={OOS_BADGE.sku}>{item.SKU}</span> : "—"}</td>
                    <td className="px-2 py-2 text-xs text-dark-text2">{item.Color || "—"}</td>
                    <td className="px-2 py-2 text-xs text-dark-text2">{item.Size || "—"}</td>
                    <td className="px-2 py-2">{item["Order #"] ? <span className={OOS_BADGE.identity}>{item["Order #"]}</span> : "—"}</td>
                    <td className="px-2 py-2 text-xs tabular-nums text-dark-text2">{formatTemplateDate(item["Order Date"]) || "—"}</td>
                    <td className="px-2 py-2 text-xs tabular-nums text-dark-text2">{formatTemplateDate(item["Date Reported"]) || "—"}</td>
                    <td className="px-2 py-2 text-xs font-semibold tabular-nums">{item.Qty || "—"}</td>
                    <td className="px-2 py-2">{item.Status ? <span className={oosStatusBadge(item.Status)}>{item.Status}</span> : "—"}</td>
                    <td className={`px-2 py-2 text-xs font-semibold tabular-nums ${isZeroInventory(item.Inventory || "") ? "text-red-600 dark:text-red-300" : "text-dark-text2"}`}>{item.Inventory || "—"}</td>
                  </tr>
                ))}
                {!items.length && (
                  <tr><td colSpan={9} className="px-3 py-8 text-center text-[11px] text-dark-text3">No reported SKUs for this style.</td></tr>
                )}
              </tbody>
            </table></ColorableTable>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-dark-border bg-dark-bg2 p-4">
        <label className="block">
          <span className="mb-1 block text-[10px] font-bold text-dark-text3">Note</span>
          <textarea value={note} maxLength={20000} rows={3} onChange={event => setNote(event.target.value)} placeholder="Add a shared note for this style…" className="input-field min-h-20 w-full resize-y py-2" />
        </label>
        {saveError && <p role="alert" className="mt-2 text-[10px] text-red-500">{saveError}</p>}
        <div className="mt-3 flex items-center justify-between gap-3">
          <span aria-live="polite" className="text-[9px] text-dark-text3">{savedAt ? "Saved" : "Saved in the dashboard database"}</span>
          <button type="button" disabled={!style || saving || loading} onClick={() => void saveNote()} className="btn-primary min-w-24">{saving ? "Saving…" : "Save note"}</button>
        </div>
      </section>
    </div>
  );
}
