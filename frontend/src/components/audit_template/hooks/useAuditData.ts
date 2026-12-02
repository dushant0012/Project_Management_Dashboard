import { useCallback, useEffect, useState } from "react";
import { request } from "../../../lib/api";
import { Payload } from "../types";

export function useAuditData(tab: string, panelKey: string) {
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => request<Payload>(`/audits/${tab}/items`)
    .then((result) => { setData(result); setFailed(false); })
    .catch(() => setFailed(true)), [tab]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    // Someone else saved: refresh rows and custom-column values without a reload.
    const refresh = () => { void load(); window.dispatchEvent(new CustomEvent("tdo:panel-columns-changed", { detail: { panelKey } })); };
    window.addEventListener("tdo:audit-updated", refresh);
    return () => window.removeEventListener("tdo:audit-updated", refresh);
  }, [load, panelKey]);

  return { data, setData, failed, load };
}
