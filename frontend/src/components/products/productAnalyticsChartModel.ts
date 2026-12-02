export type ProductAnalyticsPoint = { date: string; pageviews: number; sold: number };
export type ProductChartView = "line" | "bar" | "pie";

export function productChartView(value: unknown): ProductChartView {
  return value === "bar" || value === "pie" ? value : "line";
}

/** Contiguous date buckets keep long periods readable without dropping days. */
export function productPieBuckets(points: ProductAnalyticsPoint[]) {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const size = Math.max(1, Math.ceil(sorted.length / 7));
  const buckets: Array<{ name: string; pageviews: number; sold: number }> = [];
  for (let i = 0; i < sorted.length; i += size) {
    const group = sorted.slice(i, i + size);
    const first = group[0].date.slice(5), last = group[group.length - 1].date.slice(5);
    buckets.push({ name: first === last ? first : `${first} – ${last}`,
      pageviews: group.reduce((sum, point) => sum + point.pageviews, 0),
      sold: group.reduce((sum, point) => sum + point.sold, 0) });
  }
  return buckets;
}
