import { useEffect, useState } from "react";
import { request } from "../../../lib/api";
import { HistoryEntry } from "../types";
import { AUDIT_KEY } from "../config";

export function useHistory(itemId: number, stamp?: string) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  useEffect(() => {
    let alive = true;
    request<{ entries: HistoryEntry[] }>(`/audits/${AUDIT_KEY}/items/${itemId}/activity`)
      .then((result) => { if (alive) setEntries(result.entries); })
      .catch(() => { if (alive) setEntries([]); });
    return () => { alive = false; };
  }, [itemId, stamp]);
  return entries;
}
