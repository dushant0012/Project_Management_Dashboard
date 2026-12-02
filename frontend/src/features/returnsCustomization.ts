import type { DashboardCustomizationDefinition } from "./dashboardCustomization";

const ordered = (items: ReadonlyArray<readonly [string, string]>) =>
  items.map(([key, label], order) => ({ key, label, visible: true, order }));

export const returnsDashboardCustomization: DashboardCustomizationDefinition = {
  dashboardId: "returns",
  defaultConfig: {
    version: 1,
    general: {
      display_name: "Returns Dashboard",
      description: "Live return analytics powered by Redo · Merchandising",
      default_tab: "returns",
      refresh_seconds: 60,
    },
    tools: {
      search: true,
      filter: true,
      table: true,
      columns: true,
      sorting: true,
      pagination: true,
      show_sync: true,
      show_export: true,
    },
    tools_by_tab: {},
    tabs: ordered([
      ["returns", "Returns"],
      ["redo_return", "Redo Return"],
      ["manual_returns", "Manual Returns"],
      ["return_analysis", "Return Analysis"],
      ["connection_sheet", "Connection Sheet"],
      ["connections", "Connections"],
    ]),
    metrics: ordered([
      ["returned_items", "Returned Items"],
      ["top_reason", "Top Reason"],
      ["top_style", "Top Style"],
      ["returned_orders", "Returned Orders"],
      ["return_rate", "Return Rate"],
    ]),
    sections: ordered([
      ["metric_cards", "Metric cards"],
      ["top_styles", "Top styles"],
      ["top_reasons", "Top reasons"],
      ["returns_table", "Returns table"],
    ]),
    tables: {},
    default_filters: { period: "30d", channel: "all", exception: "all", search: "" },
    filter_columns: ["period"],
    tab_labels: {},
    hidden_tabs: [],
    display: { variance_warning: 10, variance_danger: 25, empty_value: "—" },
    saved_views: [],
    row_modal: { tabs_by_sheet: {}, enabled_by_sheet: {}, column_color_rules_by_sheet: {} },
  },
  savedViewFields: [
    { key: "style", label: "Style", kind: "text" },
    { key: "reason", label: "Reason", kind: "text" },
    { key: "status", label: "Status", kind: "text" },
    { key: "quantity", label: "Quantity", kind: "number" },
    { key: "price", label: "Price", kind: "number" },
  ],
};
