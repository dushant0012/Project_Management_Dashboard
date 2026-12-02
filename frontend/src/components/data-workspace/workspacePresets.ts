import type { DataWorkspaceColumn } from "./DataWorkspaceHost";

export type SectionWorkspacePreset = {
  title: string;
  columns: DataWorkspaceColumn[];
};

const GENERIC_COLUMNS: DataWorkspaceColumn[] = [
  { name: "Name", type: "text", filterable: true },
  { name: "Status", type: "text", filterable: true },
  { name: "Owner", type: "text", filterable: true },
  { name: "Date", type: "date", filterable: true },
  { name: "URL", type: "url", filterable: true },
  { name: "Notes", type: "text", filterable: false },
];

const WORKSPACE_PRESETS: Record<string, SectionWorkspacePreset> = {
  "shipping-cost-control": {
    title: "Shipping Cost Control Database",
    columns: [
      { name: "Shipment / Record", type: "text", filterable: true },
      { name: "Order Number", type: "text", filterable: true },
      { name: "Tracking Number", type: "text", filterable: true },
      { name: "Carrier", type: "text", filterable: true },
      { name: "Status", type: "text", filterable: true },
      { name: "Amount", type: "number", filterable: true },
      { name: "Date", type: "date", filterable: true },
      { name: "URL", type: "url", filterable: true },
      { name: "Notes", type: "text", filterable: false },
    ],
  },
  returns: {
    title: "Returns Custom Workspace",
    columns: [
      { name: "Return ID", type: "text", filterable: true },
      { name: "Order Number", type: "text", filterable: true },
      { name: "Return Date", type: "date", filterable: true },
      { name: "Style", type: "text", filterable: true },
      { name: "Product Name", type: "text", filterable: true },
      { name: "SKU", type: "text", filterable: true },
      { name: "Size", type: "text", filterable: true },
      { name: "Quantity", type: "number", filterable: true },
      { name: "Price", type: "number", filterable: true },
      { name: "Customer Email", type: "text", filterable: true },
      { name: "Reason", type: "text", filterable: true },
      { name: "Status", type: "text", filterable: true },
      { name: "Source URL", type: "url", filterable: true },
      { name: "Notes", type: "text", filterable: false },
    ],
  },
  "returns.redo": { title: "Redo Return Custom Workspace", columns: GENERIC_COLUMNS },
  "returns.manual": { title: "Manual Returns Custom Workspace", columns: GENERIC_COLUMNS },
  "returns.analysis": { title: "Return Analysis Custom Workspace", columns: GENERIC_COLUMNS },
  "product-errors": {
    title: "Product Errors Database",
    columns: [
      { name: "Style / SKU", type: "text", filterable: true },
      { name: "Product Name", type: "text", filterable: true },
      { name: "Vendor", type: "text", filterable: true },
      { name: "Channel", type: "text", filterable: true },
      { name: "Country", type: "text", filterable: true },
      { name: "Issue Type", type: "text", filterable: true },
      { name: "Severity", type: "text", filterable: true },
      { name: "Status", type: "text", filterable: true },
      { name: "Date Detected", type: "date", filterable: true },
      { name: "Source URL", type: "url", filterable: true },
      { name: "Notes", type: "text", filterable: false },
    ],
  },
};

WORKSPACE_PRESETS.product_errors = WORKSPACE_PRESETS["product-errors"];

const titleFromKey = (sectionKey: string) => sectionKey
  .split(/[-_]+/)
  .filter(Boolean)
  .map(part => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
  .join(" ");

export function resolveSectionWorkspacePreset(sectionKey: string, overrides?: Partial<SectionWorkspacePreset>): SectionWorkspacePreset {
  const preset = WORKSPACE_PRESETS[sectionKey];
  return {
    title: overrides?.title || preset?.title || `${titleFromKey(sectionKey) || "Section"} Workspace`,
    columns: overrides?.columns || preset?.columns || GENERIC_COLUMNS,
  };
}
