import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { ArrowUpRight } from "lucide-react";
import { ColumnPill } from "../ColumnPill";
import { PanelColumnControls as PC } from "../panelColumns/PanelColumnControls";
import { Badge } from "../operations/workspacePresentation";
import type { MarketplaceChannel, MarketplaceFinanceRow, MarketplaceWork } from "../../lib/marketplaceWorkspaceApi";
import { cell, identityCell, identityLink, marketplaceDate, marketplaceMoney, CheckBadge, workStatus } from "./marketplacePresentation";

const tones = ["indigo", "emerald", "rose", "amber", "violet", "sky", "slate"] as const;
function TableHeaders({ labels }: { labels: string[] }) {
  return <thead><tr><PC.Headers>{labels.map((label, index) => <th key={label} scope="col" className={`${cell} bg-dark-bg2 ${index === 0 ? "sticky left-0 z-20 border-r" : ""}`}><ColumnPill label={label} tone={tones[index % tones.length]} /></th>)}</PC.Headers></tr></thead>;
}
export function MarketplaceChannelTable({ channels, onSelect }: { channels: MarketplaceChannel[]; onSelect: (name: string) => void }) {
  return <div role="region" tabIndex={0} aria-label="Marketplace channel health" className="max-w-full overflow-x-auto rounded-md border border-dark-border"><ColorableTable id="MarketplaceTables-1"><table className="w-full border-collapse"><TableHeaders labels={["Marketplace", "Net sales · 7 days", "Shipping", "Stock check", "Account health", "Next action"]} /><tbody>
    {channels.map(channel => <tr className="h-10" key={channel.id}><PC.Cells rowId={channel.id}>
      <td className={identityCell}><button className={identityLink} onClick={() => onSelect(channel.name)}>{channel.name}<ArrowUpRight size={13} aria-hidden="true" /></button>{channel.orders_count != null && <div className="text-[11px]">{channel.orders_count.toLocaleString()} orders</div>}</td>
      <td className={cell}>{channel.sales.length ? channel.sales.map(sale => <div key={sale.currency}>{marketplaceMoney(sale.net_sales_minor, sale.currency)}</div>) : "Not verified"}</td>
      <td className={cell}><CheckBadge check={channel.shipping} /></td><td className={cell}><CheckBadge check={channel.inventory} /></td><td className={cell}><CheckBadge check={channel.health} /></td>
      <td className={`${cell} min-w-40`}><span title={channel.next_action} className="line-clamp-2">{channel.next_action}</span></td>
    </PC.Cells></tr>)}
    {!channels.length && <tr><PC.Span><td colSpan={6} className="p-8 text-center text-sm text-dark-text3">No marketplaces match these filters.</td></PC.Span></tr>}
  </tbody></table></ColorableTable></div>;
}
export function MarketplaceWorkTable({ rows, onOpen }: { rows: MarketplaceWork[]; onOpen: (id: string) => void }) {
  return <div role="region" tabIndex={0} aria-label="Marketplace priority work" className="max-w-full overflow-x-auto rounded-md border border-dark-border"><ColorableTable id="MarketplaceTables-2"><table className="w-full border-collapse"><TableHeaders labels={["Issue / marketplace", "Next action", "Owner", "Work status", "Deadline"]} /><tbody>
    {rows.map(row => <tr className="h-10" key={row.id}><PC.Cells rowId={row.id}>
      <td className={identityCell}><button className={`${identityLink} max-w-64`} title={row.title} onClick={() => onOpen(row.id)}><span className="truncate">{row.title}</span><ArrowUpRight size={13} className="shrink-0" aria-hidden="true" /></button><div className="text-[11px]">{row.channel}{row.scope ? ` · ${row.scope}` : ""}</div>{row.amount_minor != null && <div className="text-[11px]">{marketplaceMoney(row.amount_minor, row.currency)}</div>}</td>
      <td className={`${cell} min-w-40`}><span title={row.next_action} className="line-clamp-2">{row.next_action}</span></td>
      <td className={cell}>{row.owner_name || <Badge tone="warn">Unassigned</Badge>}</td>
      <td className={cell}><Badge tone={row.status === "verified" ? "good" : "neutral"}>{workStatus(row.status)}</Badge></td>
      <td className={`${cell} whitespace-nowrap`}>{row.due_at ? <div className="space-y-1">{row.overdue ? <Badge tone="bad">Overdue</Badge> : row.due_today ? <Badge tone="warn">Due today</Badge> : null}<div title={row.due_basis}>{marketplaceDate(row.due_at)}</div></div> : "—"}</td>
    </PC.Cells></tr>)}
    {!rows.length && <tr><PC.Span><td colSpan={5} className="p-8 text-center text-sm text-dark-text3">No work matches these filters.</td></PC.Span></tr>}
  </tbody></table></ColorableTable></div>;
}
export function MarketplaceFinanceTable({ rows, onSelect }: { rows: MarketplaceFinanceRow[]; onSelect: (name: string) => void }) {
  return <div role="region" tabIndex={0} aria-label="Marketplace sales and costs" className="max-w-full overflow-x-auto rounded-md border border-dark-border"><ColorableTable id="MarketplaceTables-3"><table className="w-full border-collapse"><TableHeaders labels={["Marketplace", "Orders", "Net sales", "Contribution", "Cost coverage"]} /><tbody>
    {rows.map(row => <tr className="h-10" key={`${row.channel}:${row.currency}`}><PC.Cells rowId={`${row.channel}:${row.currency}`}>
      <td className={identityCell}><button className={identityLink} onClick={() => onSelect(row.channel || "")}>{row.channel}<ArrowUpRight size={13} aria-hidden="true" /></button></td><td className={cell}>{row.orders_count ?? "—"}</td>
      <td className={cell}>{marketplaceMoney(row.net_sales_minor, row.currency)}</td><td className={cell}>{marketplaceMoney(row.contribution_minor, row.currency)}</td>
      <td className={cell}>{row.cost_complete_orders != null && (row.cost_scope_orders ?? row.orders_count) != null ? `${row.cost_complete_orders} / ${row.cost_scope_orders ?? row.orders_count} orders` : "Not verified"}</td>
    </PC.Cells></tr>)}
    {!rows.length && <tr><PC.Span><td colSpan={5} className="p-8 text-center text-sm text-dark-text3">No financial records match this scope.</td></PC.Span></tr>}
  </tbody></table></ColorableTable></div>;
}
