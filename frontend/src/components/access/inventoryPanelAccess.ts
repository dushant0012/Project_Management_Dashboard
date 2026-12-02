import type { PanelAccessConfig, SectionAccess } from "./PanelAccessDialog";

const turn = (access: SectionAccess, keys: readonly string[], on: boolean): SectionAccess =>
  ({ ...access, ...Object.fromEntries(keys.map(key => [key, on])) });

/** Inventory Health is read-only (the bots do the work), so it has View only. */
export const INVENTORY_HEALTH_ACCESS: PanelAccessConfig = {
  title: "Inventory Health access control",
  description: "Choose who can open the Inventory Health panel.",
  section: "products",
  eligible: access => access?.can_view === true,
  emptyText: "No users with Products access. Turn on Products in Admin first.",
  view: access => access?.can_feature_inventory_health === true,
  setView: (access, on) => turn(access, ["can_feature_inventory_health"], on),
};

const DROPSHIP_VIEW = ["can_feature_dropship_connection", "can_feature_dropship_connections", "can_feature_dropship_row_details"] as const;
export const DROPSHIP_ACCESS: PanelAccessConfig = {
  title: "Dropship check access control",
  description: "Manage who can view the Dropship check panel and who can edit its sheet.",
  section: "dropship_checker",
  eligible: () => true,
  emptyText: "No active users.",
  view: access => access?.can_view === true,
  setView: (access, on) => on
    ? turn({ ...access, can_view: true }, DROPSHIP_VIEW, true)
    : { ...access, can_view: false, can_edit: false, can_feature_dropship_edit_sheet: false },
  edit: access => access?.can_edit === true && access.can_feature_dropship_edit_sheet === true,
  setEdit: (access, on) => on
    ? turn({ ...access, can_view: true, can_edit: true, can_feature_dropship_edit_sheet: true }, DROPSHIP_VIEW, true)
    : { ...access, can_edit: false, can_feature_dropship_edit_sheet: false },
};

const OOS_VIEW = ["can_feature_pe_oos_overview", "can_feature_pe_oos_details", "can_feature_pe_oos_connections", "can_feature_pe_oos_image", "can_feature_pe_oos_refresh"] as const;
/** OOS lives under Product Errors; its edits follow Product Errors' own Edit, which also covers Listing Maintenance. */
export const OOS_ACCESS: PanelAccessConfig = {
  title: "OOS access control",
  description: "Choose who can open the OOS panel. Edit follows Product Errors edit access in Admin.",
  section: "product_errors",
  eligible: access => access?.can_view === true,
  emptyText: "No users with Product Errors access. Turn on Product Errors in Admin first.",
  view: access => access?.can_sub_view_product_errors_oos === true,
  setView: (access, on) => on
    ? turn({ ...access, can_sub_view_product_errors_oos: true }, OOS_VIEW, true)
    : { ...access, can_sub_view_product_errors_oos: false },
  edit: access => access?.can_edit === true,
  editLocked: () => "Edit follows Product Errors edit access — change it in Admin",
};
