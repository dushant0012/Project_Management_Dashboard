import { customerRowIds, type IdentityRow } from "./customerDirectory.ts";

type HistoryRow = IdentityRow & { synced_at?: string | null; metrics_as_of?: string | null };
type HistoryCustomer = HistoryRow & { _merged?: boolean; _rows?: readonly HistoryRow[] };

/** Same-name customers and refreshed snapshots must never share a popup cache. */
export function customerHistoryKey(customer: HistoryCustomer | null | undefined): string {
  if (!customer) return "";
  const ids = customerRowIds(customer).sort((a, b) => a - b);
  if (!ids.length) return "";
  const rows = customer._merged && customer._rows ? customer._rows : [customer];
  const revisions = [...rows].sort((a, b) => Number(a.id) - Number(b.id))
    .map(row => [row.id, row.synced_at || "", row.metrics_as_of || ""]);
  return JSON.stringify([ids, revisions]);
}
