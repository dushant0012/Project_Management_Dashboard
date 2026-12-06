/**
 * Every rebuilt page. A page is one entry here plus a settings file; the
 * template does the rest. Paths are /v2/<slug>.
 */
import { lazy, type ReactNode } from "react";
import { AuditTemplate } from "../templates/audit/AuditTemplate";
import { MasterTemplate } from "../templates/master/MasterTemplate";
import { emailMarketing } from "./emailMarketing";
import { ordersConfig } from "./orders";
import { products } from "./products";
import { seo } from "./seo";
import { customerService } from "./customerService";
import { tasksPage } from "./tasks";
import { TaskTemplate } from "../templates/task/TaskTemplate";
import { wholesale } from "./wholesale";
import { content } from "./content";
import { bookkeepingConfig } from "./bookkeeping";
import { sales } from "./sales";
import { ads } from "./ads";
import { devAudit } from "./devAudit";

// Pages with their own screen load only when opened.
const PickDeskBoard = lazy(() => import("../pick-desk/PickDeskBoard").then((m) => ({ default: m.PickDeskBoard })));
const FactoryOrders = lazy(() => import("../factory/FactoryOrders").then((m) => ({ default: m.FactoryOrders })));
const CompanyPage = lazy(() => import("../company/CompanyPage").then((m) => ({ default: m.CompanyPage })));
const BuyingDesk = lazy(() => import("../buying/BuyingDesk").then((m) => ({ default: m.BuyingDesk })));
const AccessPage = lazy(() => import("../access/AccessPage").then((m) => ({ default: m.AccessPage })));

export interface V2PageEntry {
  slug: string;
  title: string;
  /** Existing permission section that may open it (same as the backend source). */
  section: string;
  render: (canEdit: boolean) => ReactNode;
  /** Which template the page is built on ("own" = its own screen). */
  template: "master" | "audit" | "task" | "own";
}

export const V2_PAGES: V2PageEntry[] = [
  { slug: "company", title: "Company", section: "task_management", template: "own", render: () => <CompanyPage /> },
  { slug: "tasks", title: "Tasks", section: "task_management", template: "task", render: () => <TaskTemplate config={tasksPage} /> },
  { slug: "sales", title: "Sales", section: "products", template: "master", render: (canEdit) => <MasterTemplate config={sales} canEdit={canEdit} /> },
  { slug: "products", title: "Products", section: "products", template: "master", render: (canEdit) => <MasterTemplate config={products} canEdit={canEdit} /> },
  { slug: "wholesale", title: "Wholesale", section: "customer_master", template: "master", render: (canEdit) => <MasterTemplate config={wholesale} canEdit={canEdit} /> },
  { slug: "content", title: "Content", section: "content", template: "master", render: (canEdit) => <MasterTemplate config={content} canEdit={canEdit} /> },
  { slug: "buying", title: "Buying", section: "products", template: "own", render: (canEdit) => <BuyingDesk canEdit={canEdit} /> },
  { slug: "factory-orders", title: "Factory Orders", section: "products", template: "own", render: (canEdit) => <FactoryOrders canEdit={canEdit} /> },
  { slug: "bookkeeping", title: "Bookkeeping", section: "bookkeeping", template: "master", render: (canEdit) => <MasterTemplate config={bookkeepingConfig(canEdit)} canEdit={canEdit} /> },
  { slug: "pick-desk", title: "Pick Desk", section: "order_management", template: "own", render: () => <PickDeskBoard /> },
  { slug: "orders", title: "Orders", section: "order_management", template: "master", render: (canEdit) => <MasterTemplate config={ordersConfig(canEdit)} canEdit={canEdit} /> },
  { slug: "customer-service", title: "Customer Service", section: "customer_service", template: "audit", render: (canEdit) => <AuditTemplate config={customerService} canEdit={canEdit} /> },
  { slug: "seo", title: "SEO", section: "seo", template: "audit", render: (canEdit) => <AuditTemplate config={seo} canEdit={canEdit} /> },
  { slug: "email-marketing", title: "Email Marketing", section: "email", template: "master", render: (canEdit) => <MasterTemplate config={emailMarketing} canEdit={canEdit} /> },
  { slug: "ads", title: "Ads", section: "ads", template: "audit", render: (canEdit) => <AuditTemplate config={ads} canEdit={canEdit} /> },
  { slug: "dev", title: "Dev", section: "task_management", template: "audit", render: (canEdit) => <AuditTemplate config={devAudit} canEdit={canEdit} /> },
  { slug: "access", title: "Access & Safety", section: "admin", template: "own", render: () => <AccessPage /> },
];
