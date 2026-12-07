/**
 * Audit template sample — made-up rows for the AI audit template page, to design the Board on.
 * Data: backend/v2/sources/audit_template_sample.py. The flags come from the source, like Ads.
 */
import type { AuditConfig } from "../templates/audit/types";

export const auditTemplateSample: AuditConfig = {
  key: "audit-template",
  auditBoard: true,
  title: "Audit template",
  description: "Sample rows to design the Board view. Changes here can be applied to SEO, Customer Service and Ads.",
  nameLabel: "Item",
  checks: [],
  childNoun: ["part", "parts"],
  stats: [
    { label: "Spend", key: "spend", type: "currency" },
    { label: "Revenue", key: "revenue", type: "currency" },
    { label: "Orders", key: "orders", type: "number" },
  ],
  hiddenColumns: ["image"],
  popup: { highlight: ["spend", "revenue", "roas", "orders"], tabs: [] },
};
