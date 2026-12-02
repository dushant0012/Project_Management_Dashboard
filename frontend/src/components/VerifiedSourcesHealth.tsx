/*
 * Missing › Verified Sources in the shared health layout (HealthHub): a child of the Audit Template like the other
 * Product Errors tabs. A vendor is a card; Tracked / Not tracked are the board columns. The classic table stays
 * behind the Audit view | Classic switch in MissingItemsTab.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "./ops_health/HealthHub";
import { useHubExtras } from "./ops_health/hubExtras";
import type { SourceRow } from "./MissingItemsTab";

const number = (value: number | null) => (value ?? 0).toLocaleString("en-US");

function toHubModel(sources: SourceRow[]): HubModel {
  const columns: HubColumn[] = [
    { key: "tracked", title: "Tracked", hint: "Checked against both sources", ok: "No tracked vendors", tone: "good", color: "#10B981" },
    { key: "untracked", title: "Not tracked", hint: "Missing a source or not checked yet", ok: "Every vendor is tracked", tone: "warn", color: "#F59E0B" },
  ];
  const items = sources.map((row): HubItem => {
    const field = (label: string, value: string | null, url: string | null = null) => ({ label, value: value || "—", note: null, url });
    const count = [row.source_1, row.source_2].filter(Boolean).length;
    return {
      id: `source:${row.vendor}`, level: row.is_tracked ? "OK" : "YELLOW", column: row.is_tracked ? "tracked" : "untracked", title: row.vendor, tag: null,
      age: "", what: `${number(row.tdo_listings)} non-sale listings · ${count} of 2 sources`,
      tags: [{ text: `${count} of 2 sources`, tone: count === 2 ? "good" : "warn" }],
      detail: { title: row.vendor, subtitle: row.is_tracked ? "Tracked" : "Not tracked", status: null, more: 0, note: null, table: null, link: null,
        fields: [field("Non-sale listings", number(row.tdo_listings)), field("Source 1", row.source_1, row.source_1), field("Source 2", row.source_2, row.source_2)] },
    };
  });
  const tracked = sources.filter(row => row.is_tracked).length;
  return {
    overall: tracked === sources.length ? "OK" : "YELLOW", glanceTitle: "Vendors by tracking",
    headline: `${tracked} of ${sources.length} tracked`, summary: `${sources.length - tracked} vendors not tracked`,
    nums: [{ value: String(tracked), label: "Tracked", color: "#10B981" }, { value: String(sources.length - tracked), label: "Not tracked", color: "#F59E0B" }],
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function VerifiedSourcesHealth({ sources, refreshing, onRefresh, headerActions }: {
  sources: SourceRow[]; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("verified-sources");
  const model = useMemo(() => apply(toHubModel(sources)), [sources, apply]);
  if (!model) return null;
  return <HealthHub kind="verified-sources" title="Verified Sources" model={model} fetchedAt={null} tagLabel="Vendor"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand subtasks={subtasks} headerActions={headerActions} />;
}
