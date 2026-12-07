/**
 * Made-up cards for the Customize preview, used only while a page has no rows of its own
 * (e.g. an empty date range), so the Board can still be designed.
 */
import type { FieldDef, TreeRow } from "../../types";
import type { AuditedRow, Finding } from "./types";

const finding = (key: string, label: string, severity: "problem" | "attention", message: string): Finding => ({
  check: { key, label, severity, fails: () => true },
  message,
});

const SAMPLE = [
  { title: "Sample item A", health: "problem" as const, findings: [finding("s-1", "Spends more than it earns", "problem", "Sample"), finding("s-2", "Few clicks", "attention", "Sample")], owner: "Shweta" },
  { title: "Sample item B", health: "attention" as const, findings: [finding("s-3", "Worth a look", "attention", "Sample")], owner: "" },
  { title: "Sample item C", health: "good" as const, findings: [], owner: "Farzan" },
  { title: "Sample item D", health: "problem" as const, findings: [finding("s-4", "Not working", "problem", "Sample")], owner: "Prabhdeep" },
  { title: "Sample item E", health: "good" as const, findings: [], owner: "" },
];

export function sampleRows(fields: FieldDef[], groups: { key: string }[]): { rows: TreeRow[]; audits: Map<string, AuditedRow> } {
  const numeric = fields.filter((f) => ["number", "percent", "currency"].includes(f.type));
  const audits = new Map<string, AuditedRow>();
  const rows = SAMPLE.map((s, i): TreeRow => {
    const id = `preview-${i}`;
    audits.set(id, { health: s.health, findings: s.findings, dismissed: [] });
    const values: TreeRow["fields"] = {};
    numeric.forEach((f, n) => { values[f.key] = f.type === "percent" ? 1.2 + i * 0.7 + n : 120 + i * 85 + n * 40; });
    const prev: TreeRow["fields"] = {};
    numeric.forEach((f) => { const v = values[f.key]; if (typeof v === "number") prev[f.key] = v * (i % 2 ? 0.8 : 1.15); });
    return {
      id, parent_id: null, group: groups[i % Math.max(groups.length, 1)]?.key ?? null, title: s.title, subtitle: "Sample card",
      fields: values, prev, meta: { owner: s.owner, pinned: false, dismissed: {} },
      children: i === 0 ? [{ id: `${id}-0`, parent_id: id, group: null, title: "Sample part", subtitle: "", fields: values, children: [] }] : [],
    };
  });
  return { rows, audits };
}
