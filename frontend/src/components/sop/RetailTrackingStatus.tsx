import { ColumnPill, type HeaderTone } from "../ColumnPill";

export type OosWorkStatus = "No activity" | "Pending" | "In progress" | "Updated" | "Unavailable";
export function isOutOfStockTask(title: string): boolean {
  return title.trim().replace(/^\d+[.)]\s*/, "").replace(/-/g, " ").replace(/\s+/g, " ").toLowerCase() === "out of stock notifications";
}
export default function RetailTrackingStatus({ status }: { status: OosWorkStatus }) {
  const tones: Record<OosWorkStatus, HeaderTone> = { "No activity": "slate", Pending: "amber", "In progress": "sky", Updated: "emerald", Unavailable: "slate" };
  return <ColumnPill label={status} tone={tones[status]} size="sm" />;
}
