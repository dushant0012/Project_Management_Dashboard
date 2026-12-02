export type CustomPageDataSourceOption = {
  id: string;
  label: string;
  description: string;
  source_type: "sheet" | "database";
};

// Display metadata is available synchronously. Provider permissions, schemas,
// presets and store choices still come from the authenticated catalog API.
export const BUILT_IN_CUSTOM_PAGE_DATA_SOURCES: CustomPageDataSourceOption[] = [
  { id: "collection", label: "Collection", description: "Shopify collection performance enriched with analytics and SEO data.", source_type: "database" },
  { id: "products", label: "Products ", description: "Shopify products enriched with analytics, Merchant Center, returns, reviews and internal data.", source_type: "database" },
  { id: "klaviyo", label: "Klaviyo", description: "Klaviyo campaign and flow-message performance from the local sync cache.", source_type: "database" },
  { id: "audit", label: "Audit ", description: "Operational audit records loaded from a Google Sheet.", source_type: "sheet" },
  { id: "ads", label: "Ads ", description: "Meta advertising, conversion and paid-order performance.", source_type: "database" },
  { id: "sop", label: "SOP Dashboard", description: "Listings and operational SOP records from connected business sources.", source_type: "database" },
  { id: "order", label: "Order", description: "Pickups, grouped pick lists, risk reviews and RF holds from one Google Sheet workbook.", source_type: "sheet" },
  { id: "dispatch", label: "Order", description: "Pickups, pick lists, risk reviews, CS follow-ups and email notifications from one Google Sheet workbook.", source_type: "sheet" },
  { id: "shipping", label: "ShipStation / Shipping", description: "ShipStation order issues, tracking state, diagnosis and exception age.", source_type: "database" },
  { id: "freshdesk", label: "Customer Service / Freshdesk", description: "Freshdesk tickets, ownership, status, timing and customer-service details.", source_type: "database" },
  { id: "returns", label: "Returns", description: "Return orders and their current processing state from the Returns dashboard.", source_type: "database" },
  { id: "workfolio", label: "Workfolio", description: "Live team productivity, activity, apps and review data from Workfolio.", source_type: "database" },
  { id: "listing", label: "Listing", description: "Vendor listing batches, line-sheet facts and publication status managed through Viktor.", source_type: "database" },
  { id: "inventory", label: "Inventory", description: "Variant availability, inventory issues, receiving and vendor update health from connected sources.", source_type: "database" },
  { id: "customers", label: "W List / Customers", description: "The unified customer records used by the W List dashboard.", source_type: "database" },
  { id: "content", label: "Content", description: "Content workflow records stored by the Content dashboard.", source_type: "database" },
  { id: "seo", label: "SEO Audit", description: "Per-page SEO crawl results and audit fields from the SEO dashboard.", source_type: "database" },
  { id: "reviews", label: "Reviews", description: "Product review summaries used by the Reviews dashboard.", source_type: "database" },
  { id: "work_orders", label: "Work Orders", description: "Work-order activity records from the operations dashboard.", source_type: "database" },
  { id: "product_errors", label: "Listing Maintenance", description: "Product listing errors and affected styles from the Listing Maintenance database.", source_type: "database" },
  { id: "oos", label: "Out of Stock", description: "Merged OOS Overview and All OOS Items: one row per style, with SKU details in a popup.", source_type: "database" },
  { id: "manual", label: "Google Sheet", description: "Use your own Google Sheet columns as a reusable page data source.", source_type: "sheet" },
];

// These sources need page-specific setup and are kept for existing pages but
// are not shown as ready-to-use cards by default.
const NON_SELECTABLE_DATA_SOURCE_IDS = new Set(["work_orders", "product_errors"]);
export const SELECTABLE_CUSTOM_PAGE_DATA_SOURCES = BUILT_IN_CUSTOM_PAGE_DATA_SOURCES.filter(
  source => !NON_SELECTABLE_DATA_SOURCE_IDS.has(source.id),
);

export function getCustomPageDataSourceOptions(
  catalogSources?: CustomPageDataSourceOption[],
): CustomPageDataSourceOption[] {
  // Older cached catalogs may not contain newly introduced built-in cards.
  // Merge display options only; access and source configuration remain server-controlled.
  const sources = new Map(BUILT_IN_CUSTOM_PAGE_DATA_SOURCES.map(source => [source.id, source]));
  for (const source of catalogSources || []) sources.set(source.id, source);
  return [...sources.values()].filter(source => source.id !== "inventory_update");
}
