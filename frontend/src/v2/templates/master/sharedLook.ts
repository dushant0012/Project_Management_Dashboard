import type { PageLook } from "../../types";

export const MASTER_V2_PAGES = [
  { slug: "sales", label: "Sales" },
  { slug: "products", label: "Products" },
  { slug: "wholesale", label: "Wholesale" },
  { slug: "bookkeeping", label: "Bookkeeping" },
  { slug: "orders", label: "Orders" },
  { slug: "content", label: "Content" },
  { slug: "email-marketing", label: "Email Marketing" },
] as const;

/** Old sidebar links that now show the same pages (KlaviyoPage), so they get the same design. */
export const MASTER_V2_ALIASES = ["/klaviyo"];

/** Share presentation only. Page identities, vendor filters and access stay local. */
export function mergeMasterLook(local: PageLook, shared: PageLook): PageLook {
  const appearance: PageLook = {};
  for (const key of ["accent", "headerStyle", "headerCase", "rowHeight"] as const) {
    if (shared[key] !== undefined) Object.assign(appearance, { [key]: shared[key] });
  }
  const added = new Map((local.addedColumns ?? []).map(column => [column.key, column]));
  for (const column of shared.addedColumns ?? []) added.set(column.key, column);
  const columns = { ...local.columns };
  for (const [key, value] of Object.entries(shared.columns ?? {})) columns[key] = { ...columns[key], ...value };
  return {
    ...local, ...appearance, columns,
    design: shared.design,
    pinnedColumns: shared.pinnedColumns,
    addedColumns: [...added.values()],
    order: [...new Set([...(shared.order ?? []), ...(local.order ?? [])])],
    sections: { ...local.sections, ...shared.sections },
    statuses: { ...local.statuses, ...shared.statuses },
  };
}
