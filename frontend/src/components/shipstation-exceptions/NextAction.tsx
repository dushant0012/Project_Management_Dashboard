import { ExternalLink } from "lucide-react";
import type { ShipStationException } from "../../lib/api";
import { actionUrl } from "./presentation";

export function ActionDestination({ row, className = "", showLabel = false }: { row: ShipStationException; className?: string; showLabel?: boolean }) {
  const url = actionUrl(row.next_action_url);
  if (!url || row.is_closed) return null;
  return <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open destination: ${row.next_action} for ${row.store} order ${row.order_number}`} title={`Open destination: ${row.next_action}`}
    onClick={event => event.stopPropagation()} className={`inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dark-border2 px-3 text-xs font-semibold text-dark-accent transition-colors duration-150 hover:bg-dark-bg3 focus-visible:ring-2 focus-visible:ring-dark-accent md:min-h-9 ${className}`}>
    <ExternalLink size={13} aria-hidden />{showLabel && row.next_action}
  </a>;
}

export function NextAction({ row, onOpen, className }: { row: ShipStationException; onOpen: () => void; className: string }) {
  return <div className="flex flex-wrap items-center justify-center gap-1">
    <button type="button" onClick={onOpen} aria-label={`${row.next_action || "Review exception"} for ${row.store} order ${row.order_number}`} className={className}>{row.is_closed ? "View resolution" : row.next_action || "Review exception"}</button>
  </div>;
}
