export const PRODUCT_TEMPLATE_SHARED_COLUMN = "Style Number";

// Mirrors the columns exposed by the main Products table. Provider-specific
// enrichment fields remain in the dataset, but are not offered as page columns.
export const PRODUCT_TEMPLATE_SELECTABLE_COLUMNS = [
  "Image",
  "Stock",
  "Days of Inventory",
  "Vendor",
  "Retail",
  "Retail X",
  "Wholesale",
  "Wholesale X",
  "Cost",
  "Price Diff",
  "Google Label 0",
  "Volume",
  "Views",
  "Sold",
  "Retail Sold",
  "Return No",
  "Conversion Rate",
  "Total Reviews",
  "TDO Status",
  "Inventory Issues",
  "Status",
  "Created At",
] as const;

export const PRODUCT_TEMPLATE_SELECTABLE_COLUMN_SET = new Set<string>(PRODUCT_TEMPLATE_SELECTABLE_COLUMNS);
