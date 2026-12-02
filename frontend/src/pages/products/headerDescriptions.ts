import type { ProductColumnKey } from "./types";

export const PRODUCT_HEADER_DESCRIPTIONS: Record<ProductColumnKey | "gmcErrors" | "gmcDescription" | "labelStatus" | "connectionRow", string> = {
  bulkEdit: "Select products to update or push changes in bulk.",
  image: "Product image. Hover over a thumbnail to preview it.",
  style: "The product's style number. Click the number to open its details.",
  vendor: "The brand or supplier associated with this product.",
  approval: "The product's approval status in Google Merchant Center for the selected country.",
  retail: "The product's retail selling price on TDO.",
  retailMultiplier: "Retail price divided by the product's saved cost.",
  wholesale: "The product's wholesale price, based on WDO and KOS, with IM as a fallback.",
  wholesaleMultiplier: "Wholesale price divided by the product's saved cost.",
  cost: "The saved purchase cost of this product.",
  wholesaleDiff: "Shows whether wholesale prices match across WDO, KOS, and IM.",
  customLabel: "Google Shopping custom label 0. Use this value to group products for advertising campaigns.",
  customLabel1: "Google Shopping custom label 1. Use this value to group products for advertising campaigns.",
  customLabel2: "Google Shopping custom label 2. Use this value to group products for advertising campaigns.",
  customLabel3: "Google Shopping custom label 3. Use this value to group products for advertising campaigns.",
  customLabel4: "Google Shopping custom label 4. Use this value to group products for advertising campaigns.",
  labelStatus: "Green tick: a Google label is present and saved GMC data has no errors for the selected country. Red cross: labels are blank or GMC errors remain. Grey: GMC status is not yet confirmed.",
  gmcErrors: "Issues reported by Google Merchant Center for the selected country, including affected countries.",
  gmcDescription: "Details about each Google Merchant Center issue, including its reason or available resolution guidance.",
  connectionRow: "Identifies the data source row or the latest update time row for each product column.",
  semrushVolume: "Search volume recorded in the imported Semrush data.",
  semrushPosition: "Search ranking recorded in the imported Semrush data.",
  views: "Product page views during the selected reporting period.",
  sold: "Combined units sold across TDO, WDO, KOS, IM, Faire, and Faire IM for the sales period.",
  retailSold: "Retail units sold during the selected period. Used to calculate Days of Inventory.",
  returnNo: "Number of returned units during the selected reporting period.",
  returns: "Returned units divided by units sold, shown as a percentage.",
  conversionRate: "Units sold divided by product page views, shown as a percentage.",
  stock: "Current inventory quantity recorded for this product.",
  daysOfInventory: "Estimated days the current stock will last, based on retail sales during the selected period.",
  totalReviews: "Number of customer reviews recorded for this product.",
  avgRating: "Average customer review score for this product.",
  tdoChannelStatus: "The product's listing status on TDO, such as Active or Draft.",
  inventoryIssues: "Flags missing stock data or inventory differences across TDO, WDO, KOS, and IM.",
  status: "Shows missing, draft, or unpublished listings across the checked stores.",
  tags: "Labels assigned to this product for organization and filtering.",
  notes: "Internal notes saved for this product.",
  createdAt: "The product's recorded creation date.",
};

export function syncHeaderDescription(store: string, field: string): string | undefined {
  if (field === "price") {
    if (store === "TDO") return "Retail price recorded on TDO.";
    if (store === "Faire" || store === "Faire IM") return `Price recorded on ${store}. Checked against WDO's price plus 15%.`;
    return `Wholesale price recorded on ${store}. Flags differences from the other wholesale stores.`;
  }
  if (field === "inventory") {
    return store === "TDO"
      ? "Inventory quantity on TDO, used as the reference for store stock comparisons."
      : `Inventory quantity on ${store}. Flags differences from TDO.`;
  }
  if (field === "availability") return `Whether the product listing is active or published on ${store}.`;
}
