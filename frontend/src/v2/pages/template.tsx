/**
 * The AI master template's own panel: made-up records so the layout (top
 * blocks, Sheet / Board / Audit views, the pop-up template) can be seen and
 * designed without a real page. Data: backend/v2/sources/template_sample.py.
 */
import type { MasterConfig } from "../templates/master/MasterTemplate";

export const templateSample: MasterConfig = {
  key: "template",
  bot: "template-bot",
  title: "Master template",
  // The dashboard team's own page: sample layout, its tasks and its connections.
  sections: ["audit", "plan", "tasks", "skills", "connections"],
  description: "Sample records with made-up numbers, to see and design the layout every page uses.",
  nameLabel: "Record",
  searchPlaceholder: "Search the sample records…",
  noun: ["record", "records"],
  pageSize: 100,
  checks: [],
  stats: [
    { label: "Records", key: "records", type: "number", hint: "Sample" },
    { label: "Sold", key: "sold", type: "currency", hint: "Sample" },
    { label: "Orders", key: "orders", type: "number", hint: "Sample" },
    { label: "Visits", key: "visits", type: "number", hint: "Sample" },
    { label: "Returns", key: "returns", type: "currency", hint: "Sample" },
  ],
  storeLabel: (s) => s,
  initialSort: { id: "sold", desc: true },
  views: [
    { key: "money", label: "Money", columns: ["store", "sold", "orders", "returns"] },
    { key: "traffic", label: "Traffic", columns: ["store", "visits", "buy_rate", "orders"] },
  ],
  popup: {
    kindOf: () => "Sample record",
    highlight: ["sold", "orders", "visits", "stock"],
    badgeFields: ["store", "status"],
    tabs: [],
  },
};
