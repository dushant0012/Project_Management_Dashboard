/**
 * The new dashboards, as a plain list: slug, name and the tabs that can be
 * locked. Kept free of page code on purpose, so the sidebar and the Access
 * page can list them without downloading every dashboard.
 */
export interface V2MenuItem {
  slug: string;
  title: string;
  /** Tabs an admin can lock for a person: [key, name]. */
  tabs: [string, string][];
  /** Only admins ever see it. */
  adminOnly?: boolean;
}

const TEMPLATE_TABS: [string, string][] = [["audit", "Overview"], ["plan", "Plan"], ["tasks", "Tasks"], ["audits", "Audits"], ["skills", "Skills"]];

export const V2_MENU: V2MenuItem[] = [
  { slug: "company", title: "Company", tabs: [] },
  { slug: "tasks", title: "Tasks", tabs: [["inbox", "Waiting for you"], ["bots", "Bots"], ["team", "Team"]] },
  { slug: "sales", title: "Sales", tabs: TEMPLATE_TABS },
  { slug: "products", title: "Products", tabs: TEMPLATE_TABS },
  { slug: "wholesale", title: "Wholesale", tabs: TEMPLATE_TABS },
  { slug: "content", title: "Content", tabs: TEMPLATE_TABS },
  { slug: "factory-orders", title: "Factory Orders", tabs: [["offer", "Agent's offer"], ["develop", "Design & swatches"], ["order", "PO & deposit"], ["production", "Production"], ["shipping", "China → US"], ["listing", "Listing"], ["selling", "Selling & reorder"]] },
  { slug: "buying", title: "Buying", tabs: [] },
  { slug: "bookkeeping", title: "Bookkeeping", tabs: TEMPLATE_TABS },
  { slug: "pick-desk", title: "Pick Desk", tabs: [["warehouse", "Warehouse"], ["sale", "Sale / Numeros"], ["wholesale", "Wholesale"], ["pickup", "Vendor pickups"]] },
  { slug: "orders", title: "Orders", tabs: TEMPLATE_TABS },
  { slug: "customer-service", title: "Customer Service", tabs: TEMPLATE_TABS },
  { slug: "seo", title: "SEO", tabs: TEMPLATE_TABS },
  { slug: "email-marketing", title: "Email Marketing", tabs: TEMPLATE_TABS },
  { slug: "ads", title: "Ads", tabs: TEMPLATE_TABS },
  { slug: "access", title: "Access & Safety", tabs: [], adminOnly: true },
];

/** The AI templates, in their sidebar order under New dashboard (the AI audit template goes between these two). */
export const AI_TEMPLATE_PATHS = ["/master-template-v2", "/audit-template-v2", "/task-template-v2"];
