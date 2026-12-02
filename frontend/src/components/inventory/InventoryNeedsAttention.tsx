import { useContext, useState } from "react";
import { InventoryRecordModal } from "./InventoryRecordModal";
import { InventoryTable, InventoryTableContext } from "./InventoryTable";
import type { InventoryIssue, InventoryReceipt } from "../../lib/inventoryWorkspaceApi";
import type { OosCase } from "../../lib/oosWorkspaceApi";
import { dateLabel, Empty, Pager, StateBadge, tableClass } from "./presentation";
import { ArrowUpRight, Package, UserRound } from "lucide-react";

const issueDateFormat = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", year: "numeric" });
const issueTimeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

function IssueDate({ value }: { value: string }) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return <span className="inventory-attention-muted">{value || "Not recorded"}</span>;
  return <time className="inventory-attention-date" dateTime={value} data-inventory-tooltip={dateLabel(value)}>
    <span>{issueDateFormat.format(date)}</span><small>{issueTimeFormat.format(date)}</small>
  </time>;
}

export function InventoryNeedsAttention({ view, issues, orders, receipts, total, page, people, onPage, onItem, onOrder, orderPageSize = 50, onOrderPageSize }: {
  view: string; issues: InventoryIssue[]; orders: OosCase[]; receipts: InventoryReceipt[]; total: number; page: number;
  people: Record<number, string>; onPage: (page: number) => void; onItem: (id: string) => void; onOrder: (id: string) => void;
  orderPageSize?: number; onOrderPageSize?: (size: number) => void;
}) {
  const context = useContext(InventoryTableContext);
  const [selectedIssue, setSelectedIssue] = useState<InventoryIssue>();
  const openIssue = (issue: InventoryIssue) => { if (context?.config.openDetails !== false) setSelectedIssue(issue); };
  const issueIndex = issues.findIndex(issue => issue.id === selectedIssue?.id);
  return <div className={`inventory-attention-shell ${view === "issues" ? "inventory-issues-shell" : view === "orders" ? "inventory-orders-shell" : ""} overflow-auto rounded-xl border border-dark-border bg-dark-bg`}>
    {view === "issues" && <>
      <InventoryTable view="issues" className={`${tableClass} inventory-attention-table inventory-issues-table`}>
        <thead><tr>{["Image", "Style", "SKU", "Issue", "Status", "Owner", "Next action", "Opened", "Last updated"].map(header => <th key={header}>{header}</th>)}</tr></thead>
        <tbody>{issues.map(issue => {
          const owner = people[issue.owner_id ?? 0]?.trim();
          return <tr key={issue.id} data-record-id={issue.id}>
            <td><button type="button" className="inventory-item-image" aria-label={`Open ${issue.item?.style || issue.item?.sku || "inventory issue"}`} onClick={() => openIssue(issue)}>{issue.item?.image_url ? <img src={issue.item.image_url} alt="" loading="lazy" /> : <Package size={16} aria-hidden="true" />}</button></td>
            <td>{issue.item?.style ? <button type="button" onClick={() => openIssue(issue)} className="inventory-attention-item inventory-issue-item" aria-label={`Open ${issue.item.style}`}>
              <span>{issue.item.style}</span><ArrowUpRight size={12} aria-hidden="true" />
            </button> : <span className="inventory-attention-muted">—</span>}</td>
            <td><span className="inventory-attention-sku font-mono">{issue.item?.sku || "—"}</span></td>
            <td><div className="inventory-issue-description"><p>{issue.title}</p>{issue.kind && <span className="inventory-issue-kind">{issue.kind.replace(/_/g, " ")}</span>}</div></td>
            <td><StateBadge warning={issue.status !== "Verified"}>{issue.status}</StateBadge></td>
            <td><span className={`inventory-order-owner ${!owner ? "is-unassigned" : ""}`}>
              <span className="inventory-order-avatar" aria-hidden="true">{owner ? owner.split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase() : <UserRound size={12} />}</span>
              <span>{owner || "Unassigned"}</span>
            </span></td>
            <td>{issue.next_action ? <button type="button" className="inventory-order-next inventory-issue-next" data-inventory-tooltip={issue.next_action} onClick={() => openIssue(issue)}>
              <span>{issue.next_action}</span><ArrowUpRight size={12} aria-hidden="true" />
            </button> : <span className="inventory-issue-no-action">Next action not set</span>}</td>
            <td><IssueDate value={issue.created_at} /></td>
            <td><IssueDate value={issue.updated_at} /></td>
          </tr>;
        })}</tbody>
      </InventoryTable>
      {!issues.length && <Empty>No inventory issues match. Open an item to flag a check.</Empty>}
    </>}
    {view === "orders" && <>
      <InventoryTable view="orders" className={`${tableClass} inventory-attention-table inventory-orders-table`}>
        <thead><tr>{["Order", "Store / Channel", "Unavailable items", "Stock / shipping evidence", "Progress", "Owner", "Next action", "Date"].map(header => <th key={header}>{header}</th>)}</tr></thead>
        <tbody>{orders.map(order => {
          const items = order.lines.map(line => line.sku || line.style).filter(Boolean);
          const shipping = order.shipping_context;
          const owner = order.owner_name?.trim();
          return <tr key={order.id} data-record-id={order.id}>
            <td><button type="button" className="inventory-order-number" aria-label={`Open order ${order.order_number}`} onClick={() => onOrder(order.id)}>
              <span>{order.order_number.startsWith("#") ? order.order_number : `#${order.order_number}`}</span><ArrowUpRight size={12} aria-hidden="true" />
            </button></td>
            <td><span className="inventory-order-store">{order.store || order.channel || "Not mapped"}</span></td>
            <td>{items.length ? <div className="inventory-order-items">
              {items.slice(0, 2).map((label, index) => <span className="inventory-order-sku" key={index}>{label}</span>)}
              {items.length > 2 && <details className="inventory-order-more-items"><summary>+{items.length - 2} more {items.length === 3 ? "item" : "items"}</summary><div>{items.slice(2).map((label, index) => <span className="inventory-order-sku" key={index}>{label}</span>)}</div></details>}
            </div> : <span className="inventory-attention-muted">Mapping pending</span>}</td>
            <td><div className="inventory-order-evidence">
              <p className="inventory-order-stock">{order.inventory_status || "Needs verification"}</p>
              {shipping ? <details className="inventory-order-shipping">
                <summary>Shipping details{shipping.statuses.length > 0 && <span>{shipping.statuses.map(status => status.replace(/_/g, " ")).join(", ")}</span>}</summary>
                <div className="inventory-order-shipping-body">
                  {shipping.issues.length > 0 && <p>{shipping.issues.join(", ")}</p>}
                  <p>{order.has_live_shipping_evidence ? "Live evidence cached" : "Source record; carrier result not verified"}</p>
                  <time dateTime={shipping.checked_at}>{dateLabel(shipping.checked_at)}</time>
                  <a href="/shipstation-exceptions">Open Shipping<ArrowUpRight size={11} aria-hidden="true" /></a>
                </div>
              </details> : <span className="inventory-order-no-shipping">No permitted shipping match</span>}
            </div></td>
            <td><StateBadge warning={/attention|review|pending|waiting/i.test(order.stage_label)}>{order.stage_label}</StateBadge></td>
            <td><span className={`inventory-order-owner ${!owner ? "is-unassigned" : ""}`}>
              <span className="inventory-order-avatar" aria-hidden="true">{owner ? owner.split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase() : <UserRound size={12} />}</span>
              <span>{owner || "Unassigned"}</span>
            </span></td>
            <td>{order.next_action ? <button type="button" className="inventory-order-next" data-inventory-tooltip={order.next_action} onClick={() => onOrder(order.id)}>
              <span>{order.next_action}</span><ArrowUpRight size={12} aria-hidden="true" />
            </button> : <span className="inventory-attention-muted">Next action not set</span>}</td>
            <td><span className="inventory-attention-muted" aria-label="Order date unavailable">—</span></td>
          </tr>;
        })}</tbody>
      </InventoryTable>
      {!orders.length && <Empty>No open stock-related orders match.</Empty>}
    </>}
    {view === "receiving" && <><InventoryTable view="receiving" className={tableClass}><thead><tr>{["Image", "Style", "SKU", "Reference", "Type", "Expected", "Received", "Inspected", "Ready", "Damaged"].map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{receipts.map(r => <tr key={r.id} data-record-id={r.id}>
      <td><button type="button" className="inventory-item-image" aria-label={`Open inventory item ${r.item?.style || r.item?.sku || r.item_id}`} onClick={() => onItem(r.item_id)}>{r.item?.image_url ? <img src={r.item.image_url} alt="" loading="lazy" /> : <Package size={16} aria-hidden="true" />}</button></td>
      <td>{r.item?.style ? <button type="button" className="font-semibold text-indigo-600 dark:text-indigo-300" onClick={() => onItem(r.item_id)}>{r.item.style}</button> : <span className="inventory-attention-muted">—</span>}</td>
      <td><span className="font-mono text-xs">{r.item?.sku || "—"}</span></td><td>{r.reference}</td><td className="capitalize">{r.kind}</td><td>{r.expected}</td><td>{r.received}</td><td>{r.inspected}</td><td>{r.ready}</td><td>{r.damaged}</td>
    </tr>)}</tbody></InventoryTable>{!receipts.length && <Empty>No pending receiving or inspection records.</Empty>}</>}
    {selectedIssue && context && <InventoryRecordModal key={selectedIssue.id} pageId={context.pageId} itemId={selectedIssue.item_id} issue={selectedIssue}
      people={Object.entries(people).map(([id, name]) => ({ id: Number(id), name }))} canEdit={context.canEdit} busy={false}
      onClose={() => setSelectedIssue(undefined)} onRetryItem={() => onItem(selectedIssue.item_id)}
      rowPosition={issueIndex >= 0 ? issueIndex + 1 : undefined} rowCount={issues.length}
      onPreviousRow={issueIndex > 0 ? () => setSelectedIssue(issues[issueIndex - 1]) : undefined}
      onNextRow={issueIndex >= 0 && issueIndex < issues.length - 1 ? () => setSelectedIssue(issues[issueIndex + 1]) : undefined}
      actions={<div className="inventory-dialog-actions"><button type="button" className="inventory-inspection-button" onClick={() => { onItem(selectedIssue.item_id); setSelectedIssue(undefined); }}>Open inventory item<ArrowUpRight size={13} aria-hidden="true" /></button></div>} />}
    {view !== "receiving" && <Pager page={page} total={total} size={view === "orders" ? orderPageSize : 50} onChange={onPage} onSizeChange={view === "orders" ? onOrderPageSize : undefined} />}
  </div>;
}
