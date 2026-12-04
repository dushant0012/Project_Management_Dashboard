/**
 * Dev — every developer audit of the storefront (DV-001 …) with its result,
 * read from the "Developer Audit" tab of the audit sheet.
 * Data: backend/v2/sources/dev_audit.py. Template: Audit.
 */
import type { PopupTab } from "../popup/Popup";
import type { AuditConfig } from "../templates/audit/types";

const PARTS: [string, string][] = [
  ["found", "What was found"],
  ["fix", "Fix / next step"],
  ["needs", "Needed to finish the check"],
  ["how", "How it is checked"],
  ["pass_when", "Passes when"],
];

/** The sheet's long answers in full; the table only has room for one line of each. */
const checkTab: PopupTab = {
  key: "check",
  label: "The check",
  render: ({ row }) => (
    <div className="space-y-4">
      {PARTS.filter(([k]) => row.fields[k]).map(([k, label]) => (
        <section key={k}>
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-dark-text3">{label}</h4>
          <p className="mt-1 whitespace-pre-line break-words text-[13px] leading-relaxed text-dark-text">{String(row.fields[k])}</p>
        </section>
      ))}
      {row.fields.proof && (
        <a href={String(row.fields.proof)} target="_blank" rel="noreferrer" className="inline-block break-all text-[13px] font-medium text-dark-accent hover:underline">
          Open the proof
        </a>
      )}
    </div>
  ),
};

export const devAudit: AuditConfig = {
  key: "dev",
  title: "Dev",
  description: "Every developer audit of the storefront: what was tested, what failed, the proof and the fix.",
  nameLabel: "Check",
  searchPlaceholder: "Search check, area or DV number…",
  checks: [],
  isIdle: (r) => r.fields.result !== "Passed",
  idleLabel: "Not finished",
  stats: [
    { label: "Checks", key: "checks", type: "number" },
    { label: "Failed", key: "failed", type: "number" },
    { label: "Warnings", key: "warning", type: "number" },
    { label: "Passed", key: "passed", type: "number", hint: "Only in the scope that was tested" },
    { label: "Not finished", key: "open", type: "number", hint: "Not tested or only half checked" },
  ],
  hiddenColumns: ["subcategory", "needs", "how", "pass_when", "proof", "failed", "warning", "passed", "open", "checks"],
  popup: {
    kindOf: () => "Dev audit",
    highlight: [],
    badgeFields: ["result", "priority", "category"],
    tabs: [checkTab],
  },
};
