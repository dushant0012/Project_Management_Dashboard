import type { InventorySummary as Data } from "../../lib/inventoryWorkspaceApi";

export function InventorySummary({ data, orders, blocked, onSelect, activeView }: { data?: Data; orders: number | null; blocked?: number | null; verifiedOrders?: number; onSelect: (view: string) => void; activeView?: string }) {
  const cards = [
    { key: "orders", title: "Open OOS cases", value: orders },
    { key: "blocked", title: "Confirmed stock-blocked", value: blocked },
    { key: "issues", title: "Unresolved issues", value: data?.open_issues },
    { key: "vendors", title: "Overdue vendors", value: data?.overdue_vendors },
    { key: "receiving", title: "Receiving review lines", value: data?.pending_receipts },
  ];
  return <div className="inventory-summary" aria-label="Inventory priorities" style={{ gap: 10, padding: 0, border: 0, background: "transparent" }}>
    {cards.map(card => <button type="button" key={card.key} onClick={() => onSelect(card.key)} aria-label={`${card.title}: ${card.value == null ? "Unavailable" : card.value.toLocaleString()}`} aria-pressed={activeView === card.key} className={`inventory-metric inventory-metric--${card.key}`} style={{ display: "block", padding: "9px 14px", border: "1px solid var(--iw-line)", borderRadius: 8, background: "var(--iw-surface)", textAlign: "left" }}>
      <span className="inventory-metric-label" style={{ display: "block" }}>{card.title}</span>
      <span className="inventory-metric-value" style={{ display: "block", marginTop: 2, fontSize: 20, lineHeight: "24px" }}>{card.value == null ? "—" : card.value.toLocaleString()}</span>
    </button>)}
  </div>;
}
