/**
 * The AI task template's own config: the Tasks page with made-up proposals.
 * Proposals come from the AI master template's sample records
 * (backend/v2/sources/template_sample.py) and two sample checks.
 */
import type { TaskTemplateConfig } from "../templates/task/TaskTemplate";
import type { AuditConfig } from "../templates/audit/types";
import type { TreeRow } from "../types";
import { templateSample } from "./template";
import { tasksPage } from "./tasks";

const num = (r: TreeRow, k: string) => (typeof r.fields[k] === "number" ? (r.fields[k] as number) : 0);

const sampleSource: AuditConfig = {
  ...(templateSample as unknown as AuditConfig),
  checks: [
    {
      key: "low-stock",
      label: "Running out",
      severity: "problem",
      applies: (r) => !r.children.length,
      fails: (r) => num(r, "stock") < 50,
      explain: (r) => `Only ${num(r, "stock")} left in stock.`,
      fix: (r) => [`Check the open orders for "${r.title}"`, "Reorder from the supplier", "Note the expected date on the record"],
      human: "Approve the reorder amount",
    },
    {
      key: "high-returns",
      label: "Many returns",
      severity: "attention",
      applies: (r) => !r.children.length && num(r, "sold") > 0,
      fails: (r) => num(r, "returns") > num(r, "sold") * 0.25,
      explain: (r) => `Returns are ${Math.round((num(r, "returns") / num(r, "sold")) * 100)}% of sales.`,
      fix: (r) => [`Read the return reasons for "${r.title}"`, "Fix the size chart or photos if they caused it"],
    },
  ],
};

export const taskTemplateSample: TaskTemplateConfig = {
  ...tasksPage,
  description: "Sample tasks and proposals, to see and design the Tasks page. Changes here show on the Tasks page too.",
  sources: [{ page: "template", title: "Sample page", kind: "master", config: sampleSource, to: "/master-template-v2?panel=template" }],
};
