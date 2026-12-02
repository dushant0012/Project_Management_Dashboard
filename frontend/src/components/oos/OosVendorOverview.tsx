import ColorableTable from "../table/ColorableTable";
import { ArrowUpRight } from "lucide-react";
import type { OosDashboard, OosVendor } from "../../lib/oosWorkspaceApi";
import ColumnPill from "../ColumnPill";
import { Modal } from "../panel/Modal";
import { Badge, control, date, moneyGroups, Panel, sectionTitle } from "../operations/workspacePresentation";

/** Opening a vendor is a read-only inspection, including when no investigation exists. */
export default function OosVendorOverview({ vendor, cohort, onClose, onOpen }: {
  vendor: OosVendor; cohort: OosDashboard["cohort"]; onClose: () => void; onOpen: (id: string) => void;
}) {
  const investigations = vendor.investigations || [];
  const cell = "border-b border-dark-border px-3 py-3 text-center text-xs text-dark-text";
  return <Modal workspace formDialog width={1100} onClose={onClose} ariaLabel={`Vendor checks · ${vendor.vendor_name}`}
    title={<span className="block min-w-0"><span className={`block ${sectionTitle}`}>Vendor checks</span><span className="block truncate text-lg font-bold text-dark-text" title={vendor.vendor_name}>{vendor.vendor_name}</span></span>}
    footer={<p className="text-[11px] text-dark-text2">Customer resolution and vendor investigation are independent. Create or link an investigation from a customer case.</p>}>
    <div className="space-y-4 p-4 sm:p-5">
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <Panel title="Stock issue rate"><dl className="space-y-3 text-xs text-dark-text2">
          <div><dt>Reporting period</dt><dd className="mt-1 font-semibold text-dark-text">{date(cohort.start)} – {date(cohort.end)} · all channels</dd></div>
          <div><dt>Affected ordered units / total ordered units</dt><dd className="mt-1 font-semibold text-dark-text">{vendor.rate == null ? "Rate not verified" : `${vendor.rate.toFixed(1)}%`}{vendor.affected_units != null && vendor.ordered_units != null ? ` · ${vendor.affected_units} / ${vendor.ordered_units} units` : ""}</dd></div>
          {vendor.previous_rate != null && <div><dt>Previous equivalent period</dt><dd className="mt-1 font-semibold text-dark-text">{vendor.previous_rate.toFixed(1)}%{vendor.change_pp != null ? ` · ${vendor.change_pp > 0 ? "+" : ""}${vendor.change_pp.toFixed(1)} pp` : ""}</dd></div>}
          <div><dt>Coverage</dt><dd className="mt-1">{vendor.coverage}</dd></div>
        </dl>{vendor.low_volume && <div className="mt-3"><Badge tone="warn">Low volume</Badge></div>}</Panel>
        <Panel title="Affected value and inventory"><p className="text-lg font-bold text-dark-text">{moneyGroups(vendor.affected_value_by_currency)}</p>
          {vendor.unpriced_lines > 0 && <p className="mt-2 text-xs text-amber-800 dark:text-amber-300">Partial value · {vendor.unpriced_lines} unpriced lines</p>}
          {vendor.affected_orders != null && <p className="mt-2 text-xs text-dark-text2">{vendor.affected_orders} affected orders</p>}
          <dl className="mt-4 space-y-2 text-xs text-dark-text2">{([
            ["Last inventory run", vendor.last_inventory_run], ["File received", vendor.file_received_at], ["Applied", vendor.applied_at], ["Verified", vendor.verified_at],
          ] as const).filter(([, value]) => value).map(([label, value]) => <div key={label} className="flex flex-wrap justify-between gap-2"><dt>{label}</dt><dd className="font-semibold text-dark-text">{date(value)}</dd></div>)}</dl>
          {!vendor.last_inventory_run && !vendor.file_received_at && !vendor.applied_at && !vendor.verified_at && <p className="mt-3 text-xs text-dark-text2">Inventory run and read-back evidence not connected.</p>}
        </Panel>
      </div>
      {!!vendor.sku_counts?.length && <Panel title="Affected items"><div className="flex flex-wrap gap-2">{vendor.sku_counts.map(item => <span key={item.sku} className="rounded-md border border-dark-border bg-dark-bg3 px-3 py-2 text-xs text-dark-text"><strong className="">{item.sku}</strong> · {item.orders} orders{item.affected_units != null ? ` · ${item.affected_units} affected units` : ""}</span>)}</div></Panel>}
      <Panel title="Listings investigations and history">
        {investigations.length ? <div role="region" tabIndex={0} aria-label="Vendor investigation history" className="min-w-0 overflow-x-auto rounded-md border border-dark-border"><ColorableTable id="OosVendorOverview-1"><table className="w-full min-w-max text-xs"><thead><tr>
          <th scope="col" className={`${cell} sticky left-0 z-10 border-r bg-dark-bg2`}><ColumnPill label="Investigation / scope" tone="indigo" /></th>
          <th scope="col" className={cell}><ColumnPill label="Status / next action" tone="amber" /></th><th scope="col" className={cell}><ColumnPill label="Owner / cases" tone="teal" /></th><th scope="col" className={cell}><ColumnPill label="Due" tone="rose" /></th>
        </tr></thead><tbody>{investigations.map(item => <tr className="h-10" key={item.id}>
          <td className={`${cell} sticky left-0 z-10 whitespace-nowrap border-r bg-dark-bg2`}><button type="button" className={`${control} inline-flex max-w-56 items-center gap-1 font-bold text-indigo-700 dark:text-indigo-300 hover:underline`} onClick={() => onOpen(item.id)}><span className="truncate" title={item.issue_scope}>{item.issue_scope}</span><ArrowUpRight size={12} className="shrink-0" aria-hidden="true" /></button></td>
          <td className={`${cell} w-72 min-w-72`}><Badge>{item.status.replaceAll("_", " ")}</Badge>{item.next_action && <p className="mt-2">{item.next_action}</p>}</td><td className={cell}>{item.owner_name || "Unassigned"}<p className="mt-1 text-dark-text2">{item.linked_case_count} linked cases</p></td><td className={cell}>{item.due_at && date(item.due_at)}</td>
        </tr>)}</tbody></table></ColorableTable></div> : <p className="text-xs text-dark-text2">No linked investigation. Open an affected customer case to assign a vendor investigation with a specific issue scope.</p>}
      </Panel>
    </div>
  </Modal>;
}
