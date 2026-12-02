export const BUILT_IN_CUSTOM_PAGE_TEMPLATE_TYPES = ["custom", "collection", "products", "klaviyo", "audit", "ads", "sop", "order", "dispatch", "shipping", "workfolio", "listing", "inventory_update", "inventory", "oos"] as const;

export type BuiltInCustomPageTemplateType = typeof BUILT_IN_CUSTOM_PAGE_TEMPLATE_TYPES[number];
export type CustomPageTemplateType = BuiltInCustomPageTemplateType | (string & {});

export type CustomPageTemplateCapabilities = {
  presetId: string;
  description: string;
  accent: "indigo" | "violet";
  icon: "collection" | "products" | "klaviyo" | "audit" | "ads" | "sop" | "order" | "dispatch" | "shipping" | "workfolio" | "listing" | "inventory_update" | "oos";
  analyticsMode: "collection" | "products" | null;
  cellRenderer: "Master" | "collection" | "products" | "klaviyo" | "audit" | "ads" | "sop" | "order" | "shipping" | "workfolio" | "inventory_update" | "oos" | "smart" | null;
  recordPresentation: "collection" | "products" | "generic";
  managedTabs: boolean;
  productTableChrome: boolean;
  rowSelection: boolean;
  stickyColumnCount: number;
  stickyColumns: readonly string[];
  quickDateRanges: readonly number[];
  storeFilter: boolean;
  tagging: boolean;
  formEntry: boolean;
  hideColumns: readonly string[];
  sharedKeyColumn: string | null;
  defaultFilterColumns: readonly string[];
  fixedSheetTab: string | null;
  sheetQuickSetup: boolean;
  defaultSheetTabs: readonly string[];
  expandableRows: boolean;
  allowColumnReuseAcrossTabs: boolean;
};

// Every custom-page template starts with this shared behavior contract. New
// templates should override only their data source, renderer, and presentation
// differences instead of reimplementing table features in the page component.
export const MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES: Omit<CustomPageTemplateCapabilities, "presetId" | "description" | "icon" | "analyticsMode" | "cellRenderer" | "recordPresentation" | "sharedKeyColumn"> = {
  accent: "indigo",
  managedTabs: true,
  productTableChrome: false,
  rowSelection: true,
  stickyColumnCount: 2,
  stickyColumns: [],
  quickDateRanges: [7, 14, 30, 60, 90],
  storeFilter: false,
  tagging: false,
  formEntry: false,
  hideColumns: [],
  defaultFilterColumns: [],
  fixedSheetTab: null,
  sheetQuickSetup: false,
  defaultSheetTabs: [],
  expandableRows: false,
  allowColumnReuseAcrossTabs: false,
};

export type CustomPageTemplateDefinition = {
  id: CustomPageTemplateType;
  label: string;
  capabilities: CustomPageTemplateCapabilities;
};

export const CUSTOM_PAGE_TEMPLATE_REGISTRY: Record<BuiltInCustomPageTemplateType, CustomPageTemplateDefinition> = {
  custom: {
    id: "custom",
    label: "Master",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "custom_dashboard",
      description: "Adapts a complete Collection-style workspace to any selected data source.",
      icon: "collection",
      analyticsMode: null,
      cellRenderer: "Master",
      recordPresentation: "collection",
      stickyColumns: [],
      sharedKeyColumn: null,
      formEntry: true,
    },
  },
  collection: {
    id: "collection",
    label: "Collection",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "collection_dashboard",
      description: "Current custom dashboard table and collection-style record modal.",
      icon: "collection",
      analyticsMode: "collection",
      cellRenderer: "collection",
      recordPresentation: "collection",
      hideColumns: ["Handle", "Vendor"],
      stickyColumns: ["Collection", "Image"],
      sharedKeyColumn: null,
      defaultFilterColumns: ["Store"],
    },
  },
  products: {
    id: "products",
    label: "Products",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "products_dashboard",
      description: "Products page table chrome, sticky columns and resizable edit modal.",
      accent: "violet",
      icon: "products",
      analyticsMode: "products",
      cellRenderer: "products",
      recordPresentation: "products",
      productTableChrome: true,
      storeFilter: true,
      tagging: true,
      stickyColumns: ["Style Number", "Image"],
      sharedKeyColumn: "Style Number",
    },
  },
  klaviyo: {
    id: "klaviyo",
    label: "Klaviyo",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "klaviyo_dashboard",
      description: "Campaign and flow-email performance using the shared dashboard workspace.",
      icon: "klaviyo",
      analyticsMode: null,
      cellRenderer: "klaviyo",
      recordPresentation: "collection",
      stickyColumns: ["Message", "Type"],
      sharedKeyColumn: "Message",
      defaultFilterColumns: ["Type", "Status"],
    },
  },
  audit: {
    id: "audit",
    label: "Audit",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "audit_dashboard",
      description: "Audit checklists from user-selected tabs in one Google Sheet.",
      icon: "audit",
      analyticsMode: null,
      cellRenderer: "audit",
      recordPresentation: "collection",
      managedTabs: false,
      stickyColumns: ["ID", "Main Category"],
      sharedKeyColumn: "ID",
      defaultFilterColumns: ["Main Category", "Subcategory", "Priority"],
      sheetQuickSetup: true,
    },
  },
  ads: {
    id: "ads",
    label: "Ads",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "ads_dashboard",
      description: "Meta campaign performance with campaign, ad set, and ad details in the shared record workspace.",
      icon: "ads",
      analyticsMode: null,
      cellRenderer: "ads",
      recordPresentation: "generic",
      stickyColumns: ["Campaign", "Status"],
      hideColumns: ["Campaign ID", "_Ads Record Type", "_Ads Children", "_Ads Currency", "_Ads Timezone", "_Ads Account Name", "Account ID", "Audience Details"],
      sharedKeyColumn: null,
      defaultFilterColumns: ["Status"],
      expandableRows: false,
      allowColumnReuseAcrossTabs: true,
    },
  },
  sop: {
    id: "sop",
    label: "SOP",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "sop_dashboard",
      description: "All existing SOP source views inside the shared configurable workspace.",
      icon: "sop",
      analyticsMode: null,
      cellRenderer: "sop",
      recordPresentation: "generic",
      stickyColumns: ["Task", "Level"],
      hideColumns: ["SOP Row Key", "_SOP Source", "_SOP Tab", "_SOP Children", "_SOP Procedure", "_SOP Resource"],
      sharedKeyColumn: "Task",
      defaultFilterColumns: ["Owner", "Frequency", "Today", "Priority"],
      expandableRows: true,
      allowColumnReuseAcrossTabs: true,
    },
  },
  order: {
    id: "order",
    label: "Order",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "order_dashboard",
      description: "Live pickups, grouped pick lists, and separate plus combined risk/RF-hold views.",
      accent: "violet",
      icon: "order",
      analyticsMode: null,
      cellRenderer: "order",
      recordPresentation: "products",
      productTableChrome: true,
      managedTabs: false,
      rowSelection: false,
      stickyColumns: ["Order #", "SKU"],
      sharedKeyColumn: "Order #",
      defaultFilterColumns: ["Vendor", "Store", "Group", "Status", "Source Status", "Review Status", "Risk Level"],
      sheetQuickSetup: true,
      defaultSheetTabs: ["Pickups", "Pick List", "RF Hold Orders", "RISKEY"],
    },
  },
  dispatch: {
    id: "dispatch",
    label: "Order",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "dispatch_dashboard",
      description: "Live ShipStation orders, pick lists, risk reviews, CS follow-ups and notification settings.",
      accent: "violet",
      icon: "dispatch",
      analyticsMode: null,
      cellRenderer: "Master",
      recordPresentation: "generic",
      managedTabs: false,
      rowSelection: false,
      stickyColumns: [],
      sharedKeyColumn: null,
    },
  },
  inventory: {
    id: "inventory", label: "Inventory",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "inventory_dashboard", description: "Availability, inventory issues and vendor updates. Connect the Inventory source for the complete workflow.",
      icon: "products", analyticsMode: null, cellRenderer: "inventory_update", recordPresentation: "generic",
      managedTabs: false, rowSelection: false, stickyColumns: ["Style", "SKU"], sharedKeyColumn: "Style",
      quickDateRanges: [7, 30, 60, 90], formEntry: false,
    },
  },
  inventory_update: {
    id: "inventory_update",
    label: "Inventory Update",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "inventory_update_dashboard",
      description: "Inventory-style history, quantity changes and record details using your selected data source.",
      icon: "inventory_update",
      analyticsMode: null,
      cellRenderer: "inventory_update",
      recordPresentation: "generic",
      managedTabs: false,
      rowSelection: false,
      stickyColumns: ["Style"],
      stickyColumnCount: 1,
      quickDateRanges: [7, 30, 90],
      sharedKeyColumn: "Style",
    },
  },
  shipping: {
    id: "shipping",
    label: "Shipping",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "shipping_dashboard",
      description: "Live ShipStation queues for unshipped, labelled, moving, attention and delivered orders.",
      icon: "shipping",
      analyticsMode: null,
      cellRenderer: "shipping",
      recordPresentation: "collection",
      managedTabs: false,
      rowSelection: false,
      stickyColumns: ["Order Number"],
      sharedKeyColumn: "Order Number",
      defaultFilterColumns: ["Store", "Carrier", "Shipping Status"],
    },
  },
  workfolio: {
    id: "workfolio",
    label: "Workfolio",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "workfolio_dashboard",
      description: "Workfolio overview layout adapted to your selected data source.",
      icon: "workfolio",
      analyticsMode: null,
      cellRenderer: "workfolio",
      recordPresentation: "generic",
      managedTabs: false,
      rowSelection: false,
      stickyColumns: ["Employee"],
      sharedKeyColumn: "Employee",
      defaultFilterColumns: [],
    },
  },
  listing: {
    id: "listing",
    label: "Listing",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "listing_dashboard",
      description: "Product-listing intake, review and publication status from Viktor.",
      icon: "listing",
      analyticsMode: null,
      cellRenderer: null,
      recordPresentation: "generic",
      managedTabs: false,
      rowSelection: true,
      stickyColumns: ["Style"],
      sharedKeyColumn: "Style",
      defaultFilterColumns: ["Vendor", "Status", "Owner", "Target Store"],
    },
  },
  oos: {
    id: "oos",
    label: "Out of Stock",
    capabilities: {
      ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
      presetId: "oos_dashboard",
      description: "Merged OOS Overview and All OOS Items: one row per style, SKU color/size details in a popup.",
      icon: "oos",
      analyticsMode: null,
      cellRenderer: "oos",
      recordPresentation: "collection",
      productTableChrome: true,
      managedTabs: false,
      stickyColumns: ["Image", "Style"],
      storeFilter: true,
      sharedKeyColumn: "Style",
      defaultFilterColumns: ["Vendor", "Status"],
    },
  },
};

const GENERIC_TEMPLATE_CAPABILITIES: CustomPageTemplateCapabilities = {
  ...MASTER_CUSTOM_PAGE_TEMPLATE_CAPABILITIES,
  presetId: "",
  description: "Configurable data dashboard.",
  icon: "collection",
  analyticsMode: null,
  cellRenderer: null,
  recordPresentation: "generic",
  formEntry: true,
  sharedKeyColumn: null,
};

export function getCustomPageTemplate(templateType: CustomPageTemplateType | null | undefined): CustomPageTemplateDefinition | null {
  if (!templateType) return null;
  return CUSTOM_PAGE_TEMPLATE_REGISTRY[templateType as BuiltInCustomPageTemplateType] || null;
}

export function getCustomPageTemplateCapabilities(templateType: CustomPageTemplateType | null | undefined): CustomPageTemplateCapabilities {
  return getCustomPageTemplate(templateType)?.capabilities || GENERIC_TEMPLATE_CAPABILITIES;
}

/**
 * Keeps visual template capabilities separate from source field semantics.
 * A page may intentionally pair any template with any data source.
 */
export function resolveCustomPagePresentation(
  templateType: CustomPageTemplateType | null | undefined,
  dataSourceId: CustomPageTemplateType | null | undefined,
) {
  const semanticSourceId = dataSourceId || templateType;
  return {
    templateFeatures: getCustomPageTemplateCapabilities(templateType),
    sourceFeatures: getCustomPageTemplateCapabilities(semanticSourceId),
    sourceMatchesTemplate: Boolean(templateType && semanticSourceId && templateType === semanticSourceId),
  };
}

export function genericCustomPageTemplateDefinition(id: CustomPageTemplateType, label: string): CustomPageTemplateDefinition {
  return { id, label, capabilities: { ...GENERIC_TEMPLATE_CAPABILITIES, hideColumns: [], defaultFilterColumns: [] } };
}

export function templateHidesColumn(templateType: CustomPageTemplateType | null | undefined, header: string): boolean {
  const hidden = getCustomPageTemplateCapabilities(templateType).hideColumns;
  return hidden.some(column => column.toLocaleLowerCase() === header.trim().toLocaleLowerCase());
}

export const SELECTABLE_CUSTOM_PAGE_TEMPLATES = Object.values(CUSTOM_PAGE_TEMPLATE_REGISTRY)
  .filter(template => template.id !== "inventory_update");
