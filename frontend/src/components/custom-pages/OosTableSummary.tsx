import { useMemo } from "react";

export type OosSummary = { styles: number; skus: number; orders: number; quantity: number };

export function summarizeOosRows(rows: Array<Record<string, string>>): OosSummary {
  const styles = new Set<string>(), skus = new Set<string>(), orders = new Set<string>();
  let quantity = 0;
  for (const row of rows) {
    const style = (row["Style #"] || row.Style || "").trim();
    if (style && (row.Status || "").trim().toLocaleLowerCase() !== "back in stock") styles.add(style.toUpperCase());
    for (const sku of (row.SKU || "").split(",")) if (sku.trim()) skus.add(sku.trim());
    for (const order of (row["Order #"] || "").split(",")) if (order.trim()) orders.add(order.trim());
    const ordered = (row.Ordered || row.Qty || "").trim();
    if (/^-?\d+(?:\.\d+)?$/.test(ordered)) quantity += Number(ordered);
  }
  return { styles: styles.size, skus: skus.size, orders: orders.size, quantity };
}

export function OosTableSummary({ summary: serverSummary, rows, totalRows }: {
  summary?: OosSummary | null;
  rows: Array<Record<string, string>>;
  totalRows: number;
}) {
  const summary = useMemo(() => serverSummary ?? summarizeOosRows(rows), [serverSummary, rows]);
  const pageOnly = !serverSummary && totalRows > rows.length;
  const cards = [
    { label: "OOS styles", value: summary.styles },
    { label: "Reported SKUs", value: summary.skus },
    { label: "Affected orders", value: summary.orders },
    { label: "Units ordered", value: summary.quantity },
  ];
  return <section className="mb-2" aria-label={pageOnly ? "Out of stock totals for the current page" : "Out of stock totals for all matching rows"}>
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
    {cards.map(({ label, value }) => <div key={label} title={pageOnly ? "Across rows on the current page" : "Across all rows matching the current filters"} className="min-w-0 rounded-lg border border-dark-border bg-dark-bg2 px-3.5 py-2.5">
      <dt className="text-[11px] font-medium text-dark-text3">{label}</dt>
      <dd className="mt-0.5 text-xl font-semibold leading-6 tracking-tight tabular-nums text-dark-text">{value.toLocaleString()}</dd>
    </div>)}
    </dl>
  </section>;
}
