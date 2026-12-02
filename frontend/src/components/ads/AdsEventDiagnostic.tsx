import ColorableTable from "../table/ColorableTable";
﻿import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
﻿import { useState } from "react";
import { Stethoscope, RefreshCw, X } from "lucide-react";
import { api } from "../../lib/api";

interface Props {
  start: string;
  end: string;
}

interface EventRow {
  event: string;
  count: number;
}

export default function AdsEventDiagnostic({ start, end }: Props) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = (await api.getAdsDiagnoseEvents(start, end)) as { events: EventRow[] };
      setEvents(res.events ?? []);
    } catch (e: any) {
      setError(e?.message || "Failed to load events");
    } finally {
      setLoading(false);
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !events && !loading) load();
  }

  return (
    <div className="mb-4">
      <button
        onClick={toggle}
        className="text-[10px] flex items-center gap-1.5 px-2 py-1 rounded border border-dashed border-dark-text3/40 text-dark-text3 hover:border-indigo-500/60 hover:text-indigo-400 transition-colors"
        title="Show top GA4 event names firing from paid traffic"
      >
        <Stethoscope size={11} />
        {open ? "Hide" : "Show"} GA4 events diagnostic
      </button>

      {open && (
        <div className="card mt-2 max-w-xl">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-semibold">GA4 Event Names (Paid Traffic)</h3>
              <p className="text-[10px] text-dark-text3 mt-0.5">
                Top 30 events in this date range. Used to find what your funnel events are actually named.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={load}
                disabled={loading}
                className="text-[10px] flex items-center gap-1 px-2 py-1 rounded bg-dark-bg3 text-dark-text2 hover:bg-dark-border2"
                title="Re-fetch"
               aria-busy={loading}>
                <RefreshCw size={10} />  {loading ? "Refreshing…" : "Reload"} </button>
              <button
                onClick={() => setOpen(false)}
                className="text-dark-text3 hover:text-dark-text2"
                title="Close"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          {error && (
            <div className="text-[11px] text-red-300 bg-red-500/5 border border-red-500/30 rounded px-2 py-1 mb-2">
              {error}
            </div>
          )}

          {<PageLoadingBoundary compact loading={!!(loading && !events)} skeleton={<BodySkeleton name="Loading" kind="table" labels={["Event name","Count"]} rows={3} />}>{loading && !events ? null : events && events.length === 0 ? (
            <div className="text-[11px] text-dark-text3 py-4 text-center">
              No events found for paid traffic in this range.
            </div>
          ) : events ? (
            <div className="max-h-[320px] overflow-y-auto">
              <ColorableTable id="AdsEventDiagnostic-1"><table className="w-full text-xs">
                <thead className="sticky top-0 bg-dark-bg2">
                  <tr className="text-dark-text3 border-b-2 border-dark-border">
                    <th className="text-left py-2.5 font-semibold">Event name</th>
                    <th className="text-right py-2.5 font-semibold">Count</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.event} className="border-b border-dark-border/50 h-10">
                      <td className="py-2 font-mono text-dark-text">{e.event}</td>
                      <td className="text-right text-dark-text2">{e.count.toLocaleString("en-US")}</td>
                    </tr>
                  ))}
                </tbody>
              </table></ColorableTable>
            </div>
          ) : null}</PageLoadingBoundary>}
        </div>
      )}
    </div>
  );
}
