import ColorableTable from "../table/ColorableTable";
import { ArrowUpRight } from "lucide-react";
import ColumnPill from "../ColumnPill";
import type { OosCaseDetail, OosInvestigation, OosLine, OosLink } from "../../lib/oosWorkspaceApi";
import { Badge, control, date, ExternalLink, moneyGroups, Panel, sectionTitle } from "../operations/workspacePresentation";

const help = "text-xs leading-relaxed text-dark-text2";
const linkButton = `${control} inline-flex items-center justify-center gap-1 font-bold text-indigo-700 dark:text-indigo-300 hover:underline`;
const cell = "border-b border-dark-border px-3 py-3 text-center align-middle text-xs text-dark-text";
const identityCell = `${cell} sticky left-0 z-10 border-r bg-dark-bg2`;

const evidenceFields = [
  "source", "status", "provider_status", "offer_version", "message_id", "option_id", "quantity", "price", "currency",
  "sent_at", "submitted_at", "received_at", "writeback_status", "expected", "observed", "action", "amount", "verified_at",
  "message", "detail", "claim", "value", "label", "choice", "original_sku", "offered_colors", "offered_sizes",
  "approved_skus", "approved_quantities", "availability_checked_at", "notification_status", "refund_status", "pending_reason",
  "notes", "recovered_date", "qty_ordered", "qty_available", "decision", "final", "comments", "viktor_status", "ticket_id",
  "responded_at", "customer_request", "subject", "body", "updated_at", "source_reference", "note", "revision", "explicit",
  "approved_sku", "approved_qty", "availability", "conflict", "kind", "line_id", "expected_amount", "actual_amount",
  "actual_currency", "financial_status", "cancelled_quantity_verified", "customer_approved", "stock_checked",
  "amendment_verified", "price_difference_handled", "fulfillment_verified", "applied_at",
] as const;

function scalar(value: unknown): value is string | number | boolean {
  return ["string", "number", "boolean"].includes(typeof value);
}

function evidenceText(key: string, value: unknown): string {
  if (Array.isArray(value)) return value.filter(scalar).map(String).join(", ") || "Not recorded";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && (key.endsWith("_at") || key === "recovered_date")) return date(value);
  return scalar(value) ? String(value) : "Not recorded";
}

export function exactSourceUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

export function Evidence({ rows, empty }: { rows: Record<string, unknown>[]; empty: string }) {
  if (!rows.length) return <p className={help}>{empty}</p>;
  return <div className="space-y-3">{rows.map((row, index) => {
    const fields = evidenceFields.filter(key => row[key] != null && row[key] !== "" && (scalar(row[key]) || Array.isArray(row[key])));
    const url = exactSourceUrl(row.url);
    return <article key={String(row.id || index)} className="space-y-3 rounded-md border border-dark-border p-3">
      {fields.length ? <dl className="space-y-2 text-xs">{fields.map(key => <div key={key} className="flex min-w-0 flex-wrap justify-between gap-2">
        <dt className="text-dark-text2">{key.replaceAll("_", " ")}</dt>
        <dd className="max-w-full whitespace-pre-wrap break-words font-medium text-dark-text">{evidenceText(key, row[key])}</dd>
      </div>)}</dl> : <p className={help}>No displayable evidence fields are available.</p>}
      {url && <ExternalLink url={url}>Source record</ExternalLink>}
    </article>;
  })}</div>;
}

export function itemDescription(line: OosLine): string {
  return [line.sku || line.style || "Item not mapped", line.color, line.size].filter(Boolean).join(" · ");
}

export function CaseHeaderContext({ record }: { record: OosCaseDetail }) {
  const first = record.lines[0];
  return <span className="mt-1 block min-w-0 text-xs font-normal text-dark-text2">
    {first ? <><span className="">{itemDescription(first)}</span>{` · ${first.affected_quantity == null ? "Affected quantity not verified" : `${first.affected_quantity} affected units`}`}{record.lines.length > 1 && ` · +${record.lines.length - 1} more lines`}</> : "Unavailable item not mapped"}
    {` · ${moneyGroups(record.affected_value_by_currency)}`}{record.unpriced_lines > 0 && " · Price coverage incomplete"}
  </span>;
}

export function EvidenceTrail({ record, onTab }: { record: OosCaseDetail; onTab: (tab: string) => void }) {
  const latestChoice = [...record.choices].sort((a, b) => Number(b.revision || 0) - Number(a.revision || 0))[0];
  return <section className="space-y-3 border-t border-dark-border pt-4">
    <h4 className={sectionTitle}>Evidence trail</h4>
    <dl className="space-y-3 text-xs">
      <div><dt className="font-semibold text-dark-text">Customer contact</dt><dd className="mt-1 text-dark-text2">{record.first_contact_at ? `First verified contact ${date(record.first_contact_at)}` : "Successful first contact is not verified."} {record.contacts.length} recorded contact {record.contacts.length === 1 ? "entry" : "entries"}.</dd></div>
      <div><dt className="font-semibold text-dark-text">Reply / selection</dt><dd className="mt-1 whitespace-pre-wrap break-words text-dark-text2">{typeof latestChoice?.choice === "string" ? `${latestChoice.explicit === true && latestChoice.source_reference ? "Recorded choice" : "Unverified selection claim"}: ${latestChoice.choice}` : "No explicit customer choice is available."}{typeof latestChoice?.writeback_status === "string" && ` · Write-back: ${latestChoice.writeback_status.replaceAll("_", " ")}`}{latestChoice?.conflict === true && " · Conflicting choice requires review"}</dd></div>
      <div><dt className="font-semibold text-dark-text">Resolution</dt><dd className="mt-1 text-dark-text2">{record.stage_label} · {record.resolutions.length ? `${record.resolutions.length} outcome evidence records; review their verification checks.` : "Order, refund or fulfillment outcome is not verified."}</dd></div>
    </dl>
    <div className="flex flex-wrap gap-2"><button type="button" className={linkButton} onClick={() => onTab("contact")}>Review contact and choices<ArrowUpRight size={12} aria-hidden="true" /></button><button type="button" className={linkButton} onClick={() => onTab("resolution")}>Review resolution checks<ArrowUpRight size={12} aria-hidden="true" /></button></div>
  </section>;
}

export function ContactAndChoices({ record }: { record: OosCaseDetail }) {
  return <div className="space-y-4">
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <Panel title="Customer contact"><Evidence rows={record.contacts} empty="No verified message results. Check the linked source conversation." /></Panel>
      <Panel title="Reply / selection"><Evidence rows={record.choices} empty="Customer choice is not verified; a missing reply feed does not establish that the customer has not replied." /></Panel>
    </div>
    <p className={help}>{record.business === "wholesale" ? "Wholesale sheet → Victor options email → customer selection page or reply → saved choice" : "Retail sheet → Freshdesk → Victor outreach → customer reply or selection"}. This is the workflow; each step requires its own recorded evidence.</p>
    <Panel title="Alternatives"><Evidence rows={record.offers || []} empty="No linked alternative offers. Review approved options in the existing outreach workflow." />
      {(record.offers || []).some(offer => offer.price == null || !offer.availability_checked_at) && <p className={`${help} mt-3`}>Some offers have no verified price or availability check. Confirm the original option and quantities before using them.</p>}
      <p className={`${help} mt-3`}>Recheck stock and pricing before confirming. Provider acceptance proves a send attempt, not inbox delivery. A link click alone is not a customer choice. Cancellation or refund follows the approved order process.</p>
    </Panel>
  </div>;
}

const proofTitles = [
  ["choice_quantity", "Capture the exact customer choice and affected quantities"],
  ["stock", "Recheck alternative availability in the correct store/location"],
  ["order_outcome", "Verify the order amendment or successful refund in the originating channel"],
  ["fulfillment", "Verify replacement fulfillment when applicable"],
] as const;

export function ResolutionChecks({ record }: { record: OosCaseDetail }) {
  return <Panel title="What still needs proof">
    <p className="mb-4 rounded-md bg-dark-bg3 p-3 text-sm font-semibold text-dark-text">{record.resolution_summary?.detail || record.next_action}</p>
    <div className="space-y-3">{proofTitles.map(([key, title]) => {
      const check = record.resolution_checks?.find(item => item.key === key);
      const status = check?.status || "not_verified";
      return <div key={key} className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-dark-border pb-3 text-xs">
        <div className="min-w-0 flex-1"><h4 className="font-semibold text-dark-text">{check?.title || title}</h4><p className="mt-1 text-dark-text2">{check?.detail || "Required source evidence is not available."}</p></div>
        <Badge tone={status === "verified" ? "good" : status === "needs_review" ? "warn" : "neutral"}>{status === "verified" ? "Verified" : status === "not_required" ? "Not required" : status === "needs_review" ? "Needs review" : "Not verified"}</Badge>
      </div>;
    })}</div>
    <p className={`${help} mt-3`}>Partial resolutions stay open for remaining unavailable units. Customer cases close separately from vendor investigations. A task, requested refund or shipping label does not prove completion.</p>
  </Panel>;
}

const sourceRoles = [
  { key: "sheet", title: "Source Google Sheet rows", missing: "No exact source sheet row is linked." },
  { key: "order", title: "Originating order", missing: "The originating channel order has not been matched." },
  { key: "contact", title: "Customer contact and selection", missing: "No matched conversation, message or customer selection link is available." },
  { key: "shipment", title: "Replacement shipment", missing: "No matched replacement shipment is linked; applicability is not verified." },
  { key: "other", title: "Other source evidence", missing: "" },
] as const;

function sourceRole(link: OosLink): string {
  const label = `${link.source || ""} ${link.label || ""}`.toLowerCase();
  if (/sheet|spreadsheet/.test(label)) return "sheet";
  if (/shipstation|shipment|tracking/.test(label)) return "shipment";
  if (/freshdesk|ticket|victor|email|message|selection|submission|conversation/.test(label)) return "contact";
  if (/order|shopify|faire/.test(label)) return "order";
  return "other";
}

export function ConnectedRecords({ record, onInvestigation }: { record: OosCaseDetail; onInvestigation: (id: string) => void }) {
  const links = record.source_links.filter(link => exactSourceUrl(link.url));
  return <Panel title="Connected source records"><div className="grid min-w-0 gap-3 md:grid-cols-2">
    {sourceRoles.map(role => {
      const matches = links.filter(link => sourceRole(link) === role.key);
      if (role.key === "other" && !matches.length) return null;
      return <section key={role.key} className="min-w-0 space-y-3 rounded-md border border-dark-border p-3"><h4 className={sectionTitle}>{role.title}</h4>
        {matches.length ? matches.map((link, index) => <div key={`${link.url}-${index}`} className="break-words text-xs"><ExternalLink url={link.url}>{link.label || "Open source record"}</ExternalLink></div>) : <><Badge>Not verified</Badge><p className={help}>{role.missing}</p></>}
      </section>;
    })}
    <section className="min-w-0 space-y-3 rounded-md border border-dark-border p-3"><h4 className={sectionTitle}>Listings investigation</h4>{record.investigation_id ? <button type="button" className={linkButton} onClick={() => onInvestigation(record.investigation_id!)}>Open linked investigation<ArrowUpRight size={12} aria-hidden="true" /></button> : <p className={help}>No investigation linked yet. Review the vendor in Listings investigation.</p>}</section>
  </div></Panel>;
}

export function InvestigationHistory({ record, onOpen }: { record: OosCaseDetail; onOpen: (id: string) => void }) {
  const previous = (record.investigations || []).filter(item => item.id !== record.investigation_id);
  if (!previous.length) return null;
  return <section className="mt-4 space-y-3 border-t border-dark-border pt-4"><h4 className={sectionTitle}>Other linked investigations</h4>
    {previous.map(item => <div key={item.id} className="space-y-2 rounded-md border border-dark-border p-3 text-xs">
      <button type="button" onClick={() => onOpen(item.id)} className={`${linkButton} break-all`}>{item.id}<ArrowUpRight size={12} aria-hidden="true" /></button>
      <div className="flex flex-wrap gap-2"><Badge>{item.status.replaceAll("_", " ")}</Badge><span className="text-dark-text2">{item.vendor_name} · {item.owner_name || "Unassigned"}</span></div>
      <p className="whitespace-pre-wrap break-words text-dark-text2">{item.issue_scope}</p>
      {item.updated_at && <p className="text-dark-text2">Updated {date(item.updated_at)}</p>}
    </div>)}
  </section>;
}

export const inventoryGuidance: Record<string, string> = {
  "Vendor source received, fresh and complete": "Check the latest vendor file, its completeness and the vendor's actual availability.",
  "All relevant inventory batches processed": "Confirm that every relevant inventory batch processed and the latest revision was applied.",
  "Vendor, style, color, size and store mapping verified": "Compare source SKU, style, color and size with the intended variant and affected store.",
  "Snapshot or delta and stock location verified": "Confirm full snapshot versus delta, available/on-hand quantities and the intended stock location.",
  "Shared stock, reservations and update timing checked": "Check reservations, sales across stores and Faire, and delays between inventory updates.",
  "Scoped quantities read back from the source": "Compare expected quantities with the actual affected stores after intervening stock events.",
  "Cause, correction and verification documented": "Record the cause, corrective action and dated read-back evidence before closure.",
};

export function InvestigationContext({ record }: { record: OosInvestigation }) {
  const vendor = record.vendor_pattern;
  return <Panel title="Vendor issue and evidence">
    <div className="mb-4 space-y-2 text-xs">
      {record.cohort && <p className="text-dark-text2">{date(record.cohort.start)} – {date(record.cohort.end)} · all channels · order cohort</p>}
      <p className="text-lg font-bold text-dark-text">{vendor?.rate == null ? "Vendor rate not verified" : `${vendor.rate.toFixed(1)}% out-of-stock ordered units`}</p>
      <p className="text-dark-text2">{vendor?.affected_units == null ? "Affected units not verified" : `${vendor.affected_units} affected units`}{vendor?.ordered_units != null && ` / ${vendor.ordered_units} ordered units`}{vendor?.previous_rate != null && ` · Previous period ${vendor.previous_rate.toFixed(1)}%`}</p>
      <p className="font-semibold text-dark-text">{moneyGroups(vendor?.affected_value_by_currency || {})} affected cohort value · includes resolved cases</p>
      {!!vendor?.unpriced_lines && <p className="text-dark-text2">{vendor.unpriced_lines} lines awaiting price verification</p>}
      {!!vendor?.repeat_skus.length && <p className="break-words text-dark-text2">Repeated SKUs: {vendor.repeat_skus.join(" · ")}</p>}
      {vendor?.low_volume && <Badge tone="warn">Low volume</Badge>}
      <p className="text-dark-text2">{vendor?.coverage || record.cohort?.coverage || "Order and shortage coverage has not been verified."}</p>
      {(vendor?.file_received_at || vendor?.applied_at || vendor?.verified_at) && <div className="flex flex-wrap gap-x-4 gap-y-2 text-dark-text2">{vendor.file_received_at && <span>File received: {date(vendor.file_received_at)}</span>}{vendor.applied_at && <span>Applied: {date(vendor.applied_at)}</span>}{vendor.verified_at && <span>Inventory verified: {date(vendor.verified_at)}</span>}</div>}
    </div>
    <dl className="space-y-3 border-t border-dark-border pt-4 text-xs">
    <div><dt className="font-semibold text-dark-text">Affected styles and stores</dt><dd className="mt-1 whitespace-pre-wrap break-words text-dark-text2">{record.issue_scope || "Scope not recorded"}</dd></div>
    {record.reason && <div><dt className="font-semibold text-dark-text">Reason for investigation</dt><dd className="mt-1 whitespace-pre-wrap break-words text-dark-text2">{record.reason}</dd></div>}
    {record.cause && <div><dt className="font-semibold text-dark-text">Recorded finding</dt><dd className="mt-1 whitespace-pre-wrap break-words text-dark-text2">{record.cause}</dd></div>}
    {record.correction && <div><dt className="font-semibold text-dark-text">Correction</dt><dd className="mt-1 whitespace-pre-wrap break-words text-dark-text2">{record.correction}</dd></div>}
    {record.verified_at && <div><dt className="font-semibold text-dark-text">Read-back observed</dt><dd className="mt-1 text-dark-text2">{date(record.verified_at)}</dd></div>}
  </dl>{exactSourceUrl(record.evidence_url) && <div className="mt-3"><ExternalLink url={record.evidence_url}>Read-back evidence</ExternalLink></div>}
    {record.inventory_readback?.detail && <p className={`${help} mt-3`}>{record.inventory_readback.detail}</p>}
    <p className={`${help} mt-3`}>A high vendor rate triggers investigation; it does not establish the cause. Customer resolution remains independent.</p>
  </Panel>;
}

export function InventoryChecklist({ record }: { record: OosInvestigation }) {
  const checks = record.checklist?.length ? record.checklist : Object.keys(inventoryGuidance).map(title => ({ title, status: "Not verified", detail: "" }));
  return <Panel title="What Listings must check"><div className="space-y-3">{checks.map(item => {
    const guidance = inventoryGuidance[item.title];
    return <div key={item.title} className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-dark-border pb-3 text-xs"><div className="min-w-0 flex-1"><h4 className="font-semibold text-dark-text">{item.title}</h4>{guidance && <p className="mt-1 text-dark-text2">{guidance}</p>}{item.detail && <p className="mt-1 whitespace-pre-wrap break-words text-dark-text">{item.detail}</p>}</div><Badge tone={item.status === "Pending" ? "warn" : "neutral"}>{item.status.replaceAll("_", " ") || "Not verified"}</Badge></div>;
  })}</div><p className={`${help} mt-3`}>Close only after corrective evidence passes. Keep the existing vendor work and file history linked. Checklist entries are staff findings; the dated read-back evidence is separate.</p>{exactSourceUrl(record.evidence_url) && <div className="mt-3"><ExternalLink url={record.evidence_url}>Verification source</ExternalLink></div>}</Panel>;
}

export function RelatedCases({ record, onOpen }: { record: OosInvestigation; onOpen: (id: string) => void }) {
  const cases = record.cases || [];
  const headers = [["Order / channel", "indigo"], ["Unavailable item", "violet"], ["Stage / next action", "amber"], ["Owner / due", "teal"], ["Affected value", "emerald"]] as const;
  return <Panel title="Related customer cases"><div className="min-w-0 overflow-x-auto rounded-md border border-dark-border" role="region" tabIndex={0} aria-label="Customer cases linked to this investigation"><ColorableTable id="oosRecordPresentation-1"><table className="w-full min-w-max text-xs"><thead><tr>{headers.map(([label, tone], index) => <th key={label} scope="col" className={index === 0 ? identityCell : cell}><ColumnPill label={label} tone={tone} /></th>)}</tr></thead><tbody>
    {cases.map(item => <tr key={item.id} className="hover:bg-dark-bg3/50 h-10"><td className={`${identityCell} w-52 min-w-52 max-w-52`}><button type="button" className={`${linkButton} max-w-48 whitespace-nowrap`} title={item.order_number} onClick={() => onOpen(item.id)}><span className="truncate">{item.order_number}</span><ArrowUpRight size={12} className="shrink-0" aria-hidden="true" /></button><p className="mx-auto mt-1 max-w-48 truncate text-dark-text2" title={[item.customer_name, item.channel].filter(Boolean).join(" · ")}>{[item.customer_name, item.channel].filter(Boolean).join(" · ")}</p></td>
      <td className={`${cell} w-56 min-w-56`}>{item.lines.length ? item.lines.map(line => <div key={line.id} className="mb-2 last:mb-0"><p className="font-semibold">{itemDescription(line)}</p><p className="mt-1 text-dark-text2">{line.vendor_name || "Vendor not mapped"} · {line.affected_quantity == null ? "Quantity not verified" : `${line.affected_quantity} affected units`}</p></div>) : "Item not mapped"}</td>
      <td className={`${cell} w-72 min-w-72`}><Badge tone={item.stage === "completed" ? "good" : item.stage === "attention" ? "warn" : "neutral"}>{item.stage_label}</Badge><p className="mt-2">{item.next_action}</p></td><td className={cell}>{item.owner_name || "Unassigned"}{item.due_at && <p className="mt-1 text-dark-text2">{date(item.due_at)}</p>}{item.overdue && <p className="mt-1 font-semibold text-rose-700 dark:text-rose-300">{Math.max(1, Math.floor(item.overdue_hours))}h overdue</p>}</td>
      <td className={cell}><button type="button" className={linkButton} aria-label={`Open ${item.order_number} affected value`} onClick={() => onOpen(item.id)}>{moneyGroups(item.affected_value_by_currency)}<ArrowUpRight size={12} aria-hidden="true" /></button>{item.unpriced_lines > 0 && <p className="mt-1 text-dark-text2">{item.unpriced_lines} unpriced lines</p>}</td></tr>)}
    {!cases.length && <tr><td colSpan={5} className="p-6 text-center text-xs text-dark-text2">No customer cases linked.</td></tr>}
  </tbody></table></ColorableTable></div></Panel>;
}
