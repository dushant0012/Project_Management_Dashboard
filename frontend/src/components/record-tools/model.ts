export type ToolSource = "action-queue" | "risky-orders" | "pre-orders" | "shipping-cost";
export type ToolKind = "analytics" | "checklist" | "subtasks";
export type ToolConfig = { kind: ToolKind; title: string; placement: "tab" | "inline"; chart: "line" | "bar" | "pie"; group: string; metric: string };
export type ToolField = { key: string; label: string; type: "number" | "date" | "text" };
export type RecordToolContext = { source: ToolSource; order?: string; store?: string; scope?: "record" | "page"; rows: Record<string, unknown>[]; fields: ToolField[] };
const field = (key: string, label: string, type: ToolField["type"] = "text"): ToolField => ({ key, label, type });
export const ORDER_FIELDS: Record<ToolSource, ToolField[]> = {
  "action-queue": [field("order_number", "Order"), field("store", "Store"), field("issue_type", "Issue"), field("priority_label", "Priority"), field("stage", "Working status"), field("age_hours", "Pending hours", "number"), field("timestamp", "Source timestamp", "date"), field("last_event_at", "Last event", "date")],
  "risky-orders": [field("order_number", "Order"), field("customer", "Customer"), field("risk_level", "Risk level"), field("review_status", "Review status"), field("order_value", "Order value", "number"), field("date_flagged", "Date flagged", "date"), field("resolution_date", "Resolution date", "date")],
  "pre-orders": [field("order_number", "Order"), field("sku_variant", "SKU"), field("style", "Style"), field("stage", "Stage"), field("fulfillment", "Fulfillment"), field("qty", "Quantity", "number"), field("order_date", "Order date", "date"), field("ship_date", "Ship date", "date")],
  "shipping-cost": [field("order_number", "Order"), field("tracking_number", "Tracking number"), field("channel", "Store"), field("normalized_status", "Status"), field("ship_date", "Ship date", "date"), field("ups_billed_amount", "UPS billed", "number"), field("shipstation_rated", "ShipStation quoted", "number"), field("customer_paid_shipping", "Customer paid shipping", "number"), field("billed_vs_rated_delta", "Billed vs quoted difference", "number")],
};
export function orderTools(source: ToolSource, order: string, store: string, rows: object[]): RecordToolContext {
  return { source, order, store, rows: rows.map(row => ({ ...row })), fields: ORDER_FIELDS[source] };
}
export function numeric(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim().replace(/^[\$£€]\s*/, "").replace(/,/g, "");
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : null;
}
export function chartData(context: RecordToolContext, config: ToolConfig) {
  const group = context.fields.find(field => field.key === config.group);
  const metric = context.fields.find(field => field.key === config.metric && field.type === "number");
  if (!group || (config.metric !== "count" && !metric)) return { points: [], omitted: 0, error: "Choose fields available in this source." };
  if (config.chart === "line" && group.type !== "date") return { points: [], omitted: 0, error: "Choose a date field for the line graph." };
  const totals = new Map<string, number>();
  let omitted = 0;
  for (const row of context.rows) {
    let label = String(row[group.key] ?? "").trim();
    if (group.type === "date") {
      const date = /^\d{4}-\d{2}-\d{2}/.test(label) ? Date.parse(label.slice(0, 10)) : NaN;
      if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== label.slice(0, 10)) { omitted++; continue; }
      label = new Date(date).toISOString().slice(0, 10);
    }
    const value = config.metric === "count" ? 1 : numeric(row[config.metric]);
    if (value === null) { omitted++; continue; }
    label ||= "Not provided";
    totals.set(label, (totals.get(label) ?? 0) + value);
  }
  const points = [...totals].map(([name, value]) => ({ name, value }));
  if (group.type === "date") points.sort((a, b) => a.name.localeCompare(b.name));
  if (config.chart === "line" && points.length < 2) return { points, omitted, error: "This selection has fewer than two dated data points. Choose Bar or Pie; no trend history is inferred." };
  if (config.chart === "pie" && points.some(point => point.value < 0)) return { points, omitted, error: "This metric includes negative values. Use Bar or Line to show them accurately." };
  return { points, omitted, error: "" };
}
