export type CustomPageSection = "orders" | "inventory" | "listing" | "team-automation";

export interface CustomPageNavigationItem {
  id: string;
  title: string;
  icon: string;
  sidebar_section: string | null;
  data_source_id?: string | null;
  template_type?: string | null;
}

const SOURCE_SECTIONS: Record<string, CustomPageSection> = {
  order: "orders",
  dispatch: "orders",
  shipping: "orders",
  inventory: "inventory",
  inventory_update: "inventory",
  oos: "inventory",
  listing: "listing",
  collection: "listing",
  workfolio: "team-automation",
};

/** Live custom pages the owner retired (video, 17 Nov 2026) and the page that replaced each: Inventory › "Inventory"
 *  and Listing › "Listing". They leave navigation and old links open the replacement; their data stays. */
const RETIRED_CUSTOM_PAGES: Readonly<Record<string, string>> = {
  "custom-page-01b9a1c2": "/inventory/health",
  "custom-page-eacc64ba": "/listing-workspace/health",
};
export const retiredCustomPageReplacement = (id: string | undefined) =>
  id && Object.hasOwn(RETIRED_CUSTOM_PAGES, id) ? RETIRED_CUSTOM_PAGES[id] : undefined;

/** Master is saved as `custom`, independently of the selected data source. */
export function isMasterCustomPage(page: Pick<CustomPageNavigationItem, "template_type"> | undefined): boolean {
  return page?.template_type?.trim().toLowerCase() === "custom";
}

/** Master stays in Templates; all other layouts follow their source identity. */
export function customPageSection(page: Pick<CustomPageNavigationItem, "data_source_id" | "template_type"> | undefined): CustomPageSection | null {
  if (isMasterCustomPage(page)) return null;
  const source = (page?.data_source_id?.trim() || page?.template_type?.trim() || "").toLowerCase();
  return Object.hasOwn(SOURCE_SECTIONS, source) ? SOURCE_SECTIONS[source] : null;
}

/** Pages created for a data workspace keep "[Workspace:key]" in their stored title as a lookup marker; people should only see the name. */
export const displayPageTitle = (title: string | undefined | null) => (title || "").replace(/^\[Workspace:[^\]]*\]\s*/i, "") || (title || "");

export const customPagePath = (page: Pick<CustomPageNavigationItem, "id">) => `/custom-page/${encodeURIComponent(page.id)}`;

export function customPageSectionTabs(pages: readonly CustomPageNavigationItem[], section: CustomPageSection, onDelete?: (page: CustomPageNavigationItem) => void) {
  return pages.filter(page => customPageSection(page) === section).map(page => ({
    path: customPagePath(page), label: displayPageTitle(page.title), pageId: page.id,
    onDelete: onDelete ? () => onDelete(page) : undefined,
  }));
}
