/**
 * Tasks — every page's proposals to approve, what the bots are doing, and the
 * team's tasks. Template: Task. Tasks live in Task Management.
 */
import type { TaskTemplateConfig } from "../templates/task/TaskTemplate";
import type { AuditConfig } from "../templates/audit/types";
import { customerService } from "./customerService";
import { emailMarketing } from "./emailMarketing";
import { ordersConfig } from "./orders";
import { products } from "./products";
import { seo } from "./seo";
import { wholesale } from "./wholesale";
import { bookkeepingConfig } from "./bookkeeping";
import { sales } from "./sales";

export const tasksPage: TaskTemplateConfig = {
  title: "Tasks",
  description: "What's waiting for your Yes on every page, what each bot is doing, and every task in one place.",
  sources: [
    { page: "sales", title: "Sales", kind: "master", config: sales as unknown as AuditConfig, params: { limit: 300 } },
    { page: "orders", title: "Orders", kind: "master", config: ordersConfig(true) as unknown as AuditConfig, params: { status: "problem", limit: 100, sort: "age", desc: true } },
    { page: "customer-service", title: "Customer Service", kind: "audit", config: customerService, days: 30 },
    { page: "seo", title: "SEO", kind: "audit", config: seo },
    { page: "email-marketing", title: "Email Marketing", kind: "audit", config: emailMarketing, days: 30 },
    { page: "wholesale", title: "Wholesale", kind: "master", config: wholesale as unknown as AuditConfig, params: { status: "problem", limit: 60, sort: "spend_365", desc: true } },
    { page: "bookkeeping", title: "Bookkeeping", kind: "master", config: bookkeepingConfig(true) as unknown as AuditConfig, params: { limit: 200, sort: "monthly", desc: true } },
    { page: "products", title: "Products", kind: "master", config: products as unknown as AuditConfig, params: { status: "problem", limit: 60, sort: "sold", desc: true } },
  ],
};
