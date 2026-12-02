import { ColumnPill, type HeaderTone } from "../ColumnPill";
import type { SopCompliance } from "../../lib/returnsWorkspaceApi";

export default function SopComplianceStatus({ compliance }: { compliance: SopCompliance }) {
  const tones: Record<string, HeaderTone> = { good: "emerald", missing: "amber", critical: "rose", unavailable: "slate" };
  return <span title={`${compliance.reason}${compliance.last_completed_day ? ` Last completion: ${compliance.last_completed_day}.` : ""}`}><ColumnPill label={compliance.status} tone={tones[compliance.level || compliance.status.toLowerCase()] || "slate"} size="sm" /></span>;
}
