import type { DashboardCustomizationDefinition } from "./dashboardCustomization";

const ordered = (items: ReadonlyArray<readonly [string, string]>) =>
  items.map(([key, label], order) => ({ key, label, visible: true, order }));

export const productErrorsDashboardCustomization: DashboardCustomizationDefinition = {
  dashboardId: "product_errors",
  defaultConfig: {
    version: 1,
    general: {
      display_name: "Listing & Competitor Tracking",
      description: "Collect source data, find catalog gaps, and confirm what was listed",
      default_tab: "vendor_tracker",
      refresh_seconds: 60,
    },
    tools: { search: true, filter: true, table: true, columns: true, sorting: true, pagination: true, show_sync: true, show_export: true },
    tools_by_tab: {},
    tabs: ordered([
      ["vendor_tracker", "Overview"], ["incoming", "Incoming"], ["missing", "Missing"],
      ["inventory-update", "Inventory Update"], ["audit-inventory", "Audit Inventory"],
      ["listing", "Listing"], ["listing_health", "Google Listing Health"], ["oos-items", "OOS"],
      ["dashboard", "Error Overview"], ["performance", "Product Error"],
      ["connection_sheet", "Connection Sheet"], ["connections", "Connections"],
    ]),
    metrics: ordered([]),
    sections: ordered([]),
    tables: {},
    default_filters: { period: "latest", channel: "all", exception: "all", search: "" },
    filter_columns: [],
    tab_labels: {},
    hidden_tabs: [],
    display: { variance_warning: 10, variance_danger: 25, empty_value: "—" },
    saved_views: [],
    row_modal: { tabs_by_sheet: {}, enabled_by_sheet: {}, column_color_rules_by_sheet: {} },
  },
  savedViewFields: [
    { key: "product", label: "Style", kind: "text" },
    { key: "vendor", label: "Vendor", kind: "text" },
    { key: "country", label: "Country", kind: "text" },
    { key: "issue_code", label: "Issue code", kind: "text" },
  ],
};

