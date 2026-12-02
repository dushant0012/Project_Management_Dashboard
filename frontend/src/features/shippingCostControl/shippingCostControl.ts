import type { DashboardCustomizationDefinition } from "../dashboardCustomization";

export type ShippingRecord = {
  id: string; source_row: number; tracking_number: string; order_number: string;
  channel: string; order_type: string; ship_date: string | null;
  destination_service_billed: string; service_type_rated: string;
  ups_base_billed: number | null; ups_adjustment: number | null;
  ups_billed_amount: number | null; shipstation_rated: number | null;
  customer_paid_shipping: number | null; billed_vs_rated_delta: number | null;
  billed_vs_paid_delta: number | null; raw_flags: string;
  normalized_exceptions: string[]; raw_status: string;
  normalized_status: string; priority: "clean" | "review" | "high"; explanation: string;
};

export type ShippingPeriod = {
  key: string; tab: string; invoice_date: string | null; invoice_number: string;
  invoice_total: number | null; records: ShippingRecord[];
};

export type DynamicShippingTab = {
  title: string; label: string; headers: string[]; rows: Array<Record<string, string>>;
  row_count: number; analytics_compatible: boolean; missing_analytics_fields: string[];
  tab_key: string; connection_id: string; connection_name: string; sheet_url: string;
};

export type ShippingConnection = { id: string; name: string; spreadsheet_id: string; sheet_url: string; is_default: boolean; tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }> };
export type ShippingData = { spreadsheet_id: string; sheet_url: string; active_connection_id: string; connections: ShippingConnection[]; periods: ShippingPeriod[]; dynamic_tabs: DynamicShippingTab[]; format_errors: unknown[]; can_edit: boolean };

export const shippingTableColumns = [
  ["priority", "Priority"], ["tracking_number", "Tracking Number"], ["order_number", "Order Number"],
  ["channel", "Channel"], ["order_type", "Order Type"], ["ship_date", "Ship Date"],
  ["destination_service_billed", "Destination / Service Billed"], ["service_type_rated", "Service Type (Rated)"],
  ["ups_base_billed", "UPS Base Billed ($)"], ["ups_adjustment", "UPS Adjustment ($)"],
  ["ups_billed_amount", "UPS Billed Amount ($)"], ["shipstation_rated", "ShipStation Rated ($)"],
  ["customer_paid_shipping", "Customer Paid Shipping ($)"], ["billed_vs_rated_delta", "Delta: Billed vs Rated ($)"],
  ["billed_vs_paid_delta", "Delta: Billed vs Paid ($)"], ["raw_flags", "Flags"], ["action", "Action"],
] as const;

const ordered = (items: ReadonlyArray<readonly [string, string]>) => items.map(([key, label], order) => ({ key, label, visible: true, order }));

export const shippingCostControlCustomization: DashboardCustomizationDefinition = {
  dashboardId: "shipping_cost_control",
  defaultConfig: {
    version: 1,
    general: { display_name: "Shipping Cost Control", description: "Accounting workspace", default_tab: "overview", refresh_seconds: 60 },
    tools: { search: true, filter: true, table: true, columns: true, sorting: true, pagination: true, show_sync: true, show_export: true },
    tools_by_tab: {},
    tabs: ordered([
      ["overview", "Overview"], ["ledger", "Invoice Ledger"], ["exceptions", "Exception Queue"],
      ["adjustments", "Carrier Adjustments"], ["connection", "Connection Sheet"],
    ]),
    metrics: ordered([
      ["invoice_total", "Invoice total"], ["variance", "UPS vs. ShipStation rate"],
      ["collected", "Customer shipping collected"], ["exception_count", "Needs accounting action"],
    ]),
    sections: ordered([
      ["metric_cards", "Metric cards"], ["cost_comparison", "Cost vs. quote"],
      ["variance_drivers", "Variance drivers"], ["exception_preview", "Exception preview"],
    ]),
    tables: {
      exceptions: { columns: ordered(shippingTableColumns), page_size: 50 },
      adjustments: { columns: ordered(shippingTableColumns), page_size: 50 },
    },
    default_filters: { period: "latest", channel: "all", exception: "all", search: "" },
    filter_columns: ["period", "channel", "exception"],
    tab_labels: {},
    hidden_tabs: [],
    display: { variance_warning: 10, variance_danger: 25, empty_value: "—" },
    saved_views: [],
    row_modal: { tabs_by_sheet: {}, enabled_by_sheet: {}, column_color_rules_by_sheet: {} },
  },
  savedViewFields: [
    { key: "priority", label: "Priority", kind: "text" }, { key: "channel", label: "Channel", kind: "text" },
    { key: "order_type", label: "Order type", kind: "text" }, { key: "normalized_status", label: "Status", kind: "text" },
    { key: "raw_flags", label: "Flags", kind: "text" }, { key: "ups_billed_amount", label: "UPS billed amount", kind: "number" },
    { key: "ups_adjustment", label: "UPS adjustment", kind: "number" },
    { key: "billed_vs_rated_delta", label: "Billed vs rated delta", kind: "number" },
    { key: "billed_vs_paid_delta", label: "Billed vs paid delta", kind: "number" },
  ],
};

export async function loadShippingData(refresh = false): Promise<ShippingData> {
  const token = localStorage.getItem("tdo_token");
  const response = await fetch(`/api/shipping-cost-control/data${refresh ? "?refresh=true" : ""}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.detail || "Unable to load shipping data. Please try again.");
  }
  const payload = await response.json() as ShippingData;
  const activeConnectionId = payload.active_connection_id || payload.connections?.find(connection => connection.is_default)?.id || "";
  if (!activeConnectionId) return { ...payload, active_connection_id: "" };
  return {
    ...payload,
    active_connection_id: activeConnectionId,
    dynamic_tabs: (payload.dynamic_tabs || []).filter(tab => tab.connection_id === activeConnectionId),
    periods: (payload.periods || []).filter(period => period.key.startsWith(`${activeConnectionId}:`)),
  };
}

export const money = (value: number | null | undefined) =>
  value == null ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);

export const signedMoney = (value: number | null | undefined) => {
  if (value == null) return "—";
  return `${value >= 0 ? "+" : "−"}${money(Math.abs(value))}`;
};

export function periodLabel(period: ShippingPeriod) {
  const date = period.invoice_date
    ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(`${period.invoice_date}T00:00:00`))
    : period.tab;
  return period.invoice_number ? `${date} · ${period.invoice_number}` : date;
}

export function metrics(records: ShippingRecord[], invoiceTotal: number | null) {
  const sum = (key: keyof ShippingRecord) => records.reduce((total, row) => {
    const value = row[key]; return total + (typeof value === "number" ? value : 0);
  }, 0);
  const available = (key: keyof ShippingRecord) => records.some(row => typeof row[key] === "number");
  const billed = sum("ups_billed_amount");
  const quoted = sum("shipstation_rated");
  const base = available("ups_base_billed") ? sum("ups_base_billed") : null;
  const adjustments = available("ups_adjustment") ? sum("ups_adjustment") : null;
  const collectedRecords = records.filter(r => r.customer_paid_shipping != null);
  const collected = collectedRecords.reduce((total, r) => total + (r.customer_paid_shipping || 0), 0);
  const variance = billed - quoted;
  const exceptionRecords = records.filter(r => r.priority !== "clean");
  const categoryAmounts = new Map<string, { amount: number; count: number }>();
  exceptionRecords.forEach(row => row.normalized_exceptions.forEach(category => {
    const prior = categoryAmounts.get(category) || { amount: 0, count: 0 };
    const amount = category.includes("correction") || category.includes("audit")
      ? row.ups_adjustment || 0 : row.billed_vs_rated_delta || 0;
    categoryAmounts.set(category, { amount: prior.amount + amount, count: prior.count + 1 });
  }));
  const drivers = [...categoryAmounts.entries()].map(([name, value]) => ({ name, ...value }))
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  return {
    invoiceTotal: invoiceTotal ?? billed, shipmentCount: records.length, billed, quoted, base,
    adjustments, collected, collectedCount: collectedRecords.length, variance,
    variancePct: quoted ? variance / quoted : null, exceptionCount: exceptionRecords.length,
    exceptionRecords, drivers,
  };
}

export function exportVisibleRows(records: ShippingRecord[], filename: string) {
  const headers = ["Tracking Number", "Order Number", "Channel", "Order Type", "Ship Date", "UPS Base Billed", "UPS Adjustment", "UPS Billed Amount", "ShipStation Rated", "Customer Paid Shipping", "Billed vs Rated", "Flags", "Status"];
  const rows = records.map(r => [r.tracking_number, r.order_number, r.channel, r.order_type, r.ship_date || "", r.ups_base_billed, r.ups_adjustment, r.ups_billed_amount, r.shipstation_rated, r.customer_paid_shipping, r.billed_vs_rated_delta, r.raw_flags, r.raw_status]);
  const escape = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const table = `<table><thead><tr>${headers.map(value => `<th>${escape(value)}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(value => `<td>${escape(value)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const blob = new Blob([`<html><head><meta charset="utf-8"></head><body>${table}</body></html>`], { type: "application/vnd.ms-excel;charset=utf-8" });
  const url = URL.createObjectURL(blob); const anchor = document.createElement("a");
  anchor.href = url; anchor.download = `${filename}.xls`; anchor.click(); URL.revokeObjectURL(url);
}
