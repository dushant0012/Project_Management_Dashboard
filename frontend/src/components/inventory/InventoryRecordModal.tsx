import { InventoryIssueInfo } from "./InventoryIssueInfo";
import { connectedRecordKey } from "../customer-master/connectedCustomerFields";
import { InventoryItemInfo } from "./InventoryItemInfo";
import { dateLabel } from "./presentation";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../../lib/api";
import type { InventoryDetail, InventoryItem, InventoryIssue } from "../../lib/inventoryWorkspaceApi";
import type { RowModalTabCustomization } from "../../features/dashboardCustomization";
import { ShippingRowModal, type RowModalInfoCardSize } from "../shipping-cost-control/ShippingRowModal";
import { ConnectedReachoutsTab } from "../customer-master/ConnectedCustomerTabs";

const SOURCE = "inventory";
const FIELD_PREFIX = "inventory-field:";
type Layout = { tabs: RowModalTabCustomization[]; fields: string[]; overviewFields?: string[]; overviewSizes: Record<string, RowModalInfoCardSize> };
const layoutFrom = (config: Record<string, any>, source = SOURCE): Layout => ({
  tabs: config.tabs_by_source?.[source] || [],
  fields: config[`${source}_modal_fields`] || [],
  overviewFields: Array.isArray(config[`${source}_modal_overview_fields`]) ? config[`${source}_modal_overview_fields`] : undefined,
  overviewSizes: config[`${source}_modal_overview_sizes`] && typeof config[`${source}_modal_overview_sizes`] === "object" ? config[`${source}_modal_overview_sizes`] : {},
});

/** Shared record tools use exact inventory item IDs; stock remains owned by Inventory. */
export function InventoryRecordModal({ pageId, itemId, data, initialData, issue, actions, itemError, onRetryItem, people, canEdit, busy, onClose, children, rowPosition, rowCount, onPreviousRow, onNextRow }: {
  pageId: string; itemId: string; data?: InventoryDetail; initialData?: InventoryItem; itemError?: string; onRetryItem: () => void; people: { id: number; name: string }[];
  issue?: InventoryIssue; actions?: ReactNode; canEdit: boolean; busy: boolean; onClose: () => void; children?: ReactNode;
  rowPosition?: number; rowCount?: number; onPreviousRow?: () => void; onNextRow?: () => void;
}) {
  const recordSource = issue ? "inventory-issues" : SOURCE;
  const recordId = issue?.id || itemId;
  const [layout, setLayout] = useState<Layout>({ tabs: [], fields: [], overviewSizes: {} });
  const [reachOutIds,setReachOutIds]=useState<number[] | null>(null);
  const [reachOutPeople,setReachOutPeople]=useState<{id:number;name:string}[]>(people);
  const [ready, setReady] = useState(false);
  const [contentReady, setContentReady] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    setReady(false);
    api.customPages.getWorkspace(pageId).then(({ config }) => {
      if (alive) { setLayout(layoutFrom(config, recordSource)); setReachOutIds(Array.isArray(config.reach_out_user_ids) ? config.reach_out_user_ids : null); setError(""); setReady(true); }
    }).catch(err => { if (alive) setError(err instanceof Error ? err.message : "Could not load record tools"); });
    return () => { alive = false; };
  }, [pageId, recordSource, retry]);
  useEffect(()=>{let alive=true;if(reachOutIds!==null) api.customPages.listReachOutUsers().then(r=>{if(alive)setReachOutPeople(r.users);}).catch(()=>{if(alive)setReachOutPeople(people);});return()=>{alive=false;};},[reachOutIds]);
  const updateLayout = async (changes: Partial<Layout>) => {
    // Read the current workspace so unrelated page configuration is preserved.
    const { config } = await api.customPages.getWorkspace(pageId);
    const next = { ...layoutFrom(config, recordSource), ...changes };
    await api.customPages.saveWorkspace(pageId, {
      ...config,
      tabs_by_source: { ...config.tabs_by_source, [recordSource]: next.tabs },
      [`${recordSource}_modal_fields`]: next.fields,
      [`${recordSource}_modal_overview_fields`]: next.overviewFields,
      [`${recordSource}_modal_overview_sizes`]: next.overviewSizes,
    });
    setLayout(next);
  };
  const loadContent = useCallback(async () => {
    setContentReady(false);
    const response = await api.customPages.getRowContent(pageId, recordSource, recordId);
    setFieldValues(Object.fromEntries(Object.entries(response.items)
      .filter(([id]) => id.startsWith(FIELD_PREFIX))
      .map(([id, entry]) => [id.slice(FIELD_PREFIX.length), String(entry.value.value ?? "")])));
    setContentReady(true);
    return response;
  }, [pageId, recordSource, recordId]);
  const source = data ?? initialData;
  const baseRow = useMemo((): Record<string, string> => issue ? {
    Issue: issue.title, Status: issue.status, "Check type": issue.kind.replace(/_/g, " "),
    Owner: people.find(person => person.id === issue.owner_id)?.name || "Unassigned",
    "Next action": issue.next_action, "Checked quantity": issue.checked_quantity == null ? "Unconfirmed" : String(issue.checked_quantity),
    "Follow-up": dateLabel(issue.due_at), Opened: dateLabel(issue.created_at), Updated: dateLabel(issue.updated_at), Evidence: issue.evidence,
    Style: issue.item?.style || "", SKU: issue.item?.sku || "", Store: issue.item?.store_name || "", Brand: issue.item?.brand || "",
    "Item reference": itemId, "Issue reference": issue.id,
  } : {
    Style: source?.style || "", SKU: source?.sku || "", Store: source?.store_name || "", Brand: source?.brand || "",
    Size: source?.size || "", Color: source?.color || "", Status: source?.state || "",
    "Warehouse available": String(source?.available ?? "Unconfirmed"), "On hand": String(source?.on_hand ?? "Unconfirmed"),
    Committed: String(source?.committed ?? "Unconfirmed"), Incoming: String(source?.incoming ?? "Unconfirmed"),
    Unavailable: String(source?.unavailable ?? "Unconfirmed"), "Vendor reported": String(source?.vendor_quantity ?? "Unconfirmed"),
    Route: source ? source.route === "warehouse" ? "Warehouse first" : "Vendor verification" : "",
    "Stock updated": source?.stock_updated_at ? dateLabel(source.stock_updated_at) : "Not recorded",
    "Item reference": itemId, "Variant ID": source?.variant_id || "", "Product ID": source?.product_id || "",
    "Primary stock item": source?.mapping?.canonical_id || source?.canonical_id || "",
  }, [source, itemId, issue, people]);
  // Stored team fields must never replace source-owned inventory facts.
  const row = useMemo(() => ({ ...fieldValues, ...baseRow, _row_id: recordId }), [baseRow, fieldValues, recordId]);
  const customFields = layout.fields.filter(header => !Object.prototype.hasOwnProperty.call(baseRow, header));
  const headers = [...Object.keys(baseRow), ...customFields];
  const editable = canEdit && ready && contentReady && (!!data || !!issue) && !busy;
  const recordName = issue?.title || (source ? [source.style || source.sku, source.store_name].filter(Boolean).join(" / ") : "Inventory item");
  const tagRecordId = issue ? `${recordSource}:${recordId}` : recordId;
  const loadTagCatalog = useCallback(
    () => api.customPages.getTagCatalog(pageId, SOURCE, tagRecordId, recordName),
    [tagRecordId, pageId, recordName],
  );
  const saveTagCatalog = useCallback((
    categories: Array<{ name: string; tags: string[] }>,
    selectedTags: string[],
    previousCategoryNames: string[],
  ) => api.customPages.saveTagCatalog(pageId, {
    categories,
    previous_category_names: previousCategoryNames,
    record_key: tagRecordId,
    record_name: recordName,
    selected_tags: selectedTags,
  }, SOURCE), [tagRecordId, pageId, recordName]);
  const saveField = async (header: string, value: string) => {
    if (!editable || !customFields.includes(header)) throw new Error("Inventory source fields are read only");
    await api.customPages.saveRowContent(pageId, { source_key: recordSource, row_id: recordId, content_id: FIELD_PREFIX + header, content_kind: "text", value: { value } });
    setFieldValues(current => ({ ...current, [header]: value }));
  };
  return <ShippingRowModal
    dialogClassName={issue ? "inventory-issue-dialog" : "inventory-availability-dialog"}
    tabTitle={`${recordSource}:${pageId}`} contextLabel={issue ? "Inventory check" : "Inventory"} recordTitle={recordName}
    row={row} rows={[row]} headers={headers} readOnlyHeaders={Object.keys(baseRow)} tabs={layout.tabs}
    columnColorRules={{}} collectionStyle canEdit={editable} canConfigure={editable}
    onClose={() => { if (!busy) onClose(); }} rowPosition={rowPosition} rowCount={rowCount}
    onPreviousRow={busy ? undefined : onPreviousRow} onNextRow={busy ? undefined : onNextRow}
    onTabsChange={tabs => updateLayout({ tabs })} onColumnColorRulesChange={async () => {}}
    kpiColumns={[]}
    overviewActions={<>{error && <div className="inventory-dialog-error" role="alert">{error}<button type="button" className="btn-secondary" onClick={() => setRetry(value => value + 1)}>Retry record tools</button></div>}{actions}</>}
    overviewContent={(_openTab, infoLayout) => issue ? <InventoryIssueInfo row={row} headers={infoLayout.headers} customFields={customFields} canEdit={editable} onSave={saveField} /> : <><InventoryItemInfo
      item={source} row={row} headers={infoLayout.headers} customFields={customFields} canEdit={editable} error={itemError} onRetry={onRetryItem} onSave={saveField}
    /></>}
    overviewColumns={layout.overviewFields ?? headers}
    overviewFieldSizes={layout.overviewSizes}
    onOverviewColumnsChange={overviewFields => updateLayout({ overviewFields })}
    onOverviewFieldSizesChange={overviewSizes => updateLayout({ overviewSizes })}
    onAddColumn={async name => {
      const clean = name.trim();
      if (!clean || clean.length > 64 || clean.startsWith("_") || headers.some(header => header.toLowerCase() === clean.toLowerCase())) throw new Error("Choose a unique field name of up to 64 characters");
      await updateLayout({ fields: [...layout.fields, clean] });
    }}
    onSaveField={saveField}
    loadContent={loadContent}
    loadTagCatalog={loadTagCatalog}
    saveTagCatalog={saveTagCatalog}
    saveStoredContent={(content, value) => content.kind === "field" ? saveField(content.source_column, String(value.value ?? "")) : api.customPages.saveRowContent(pageId, {
      source_key: recordSource, row_id: recordId, content_id: content.id, content_kind: content.kind, value,
    })}
    extraTabs={issue ? [{ id: "builtin-work", label: "Work", content: <ConnectedReachoutsTab
      row={baseRow} recordKey={connectedRecordKey(baseRow, `${pageId}:${recordSource}:${recordId}`)} pageId={pageId} sourceKey={recordSource} rowId={recordId}
      canEdit={editable} allowedAssignees={reachOutIds === null ? people : reachOutPeople.filter(person => reachOutIds.includes(person.id))}
    /> }] : [{ id: "inventory-details", label: "Inventory details", content: <>{error && <div role="alert" className="mb-3 text-sm text-red-600">{error} <button className="btn-secondary" onClick={() => setRetry(value => value + 1)}>Retry record tools</button></div>}{children}</> }, { id: "connected-reachouts", label: "Reachouts", content: <ConnectedReachoutsTab
      row={baseRow} recordKey={`${pageId}:${SOURCE}:${itemId}`} pageId={pageId} sourceKey={SOURCE} rowId={itemId}
      canEdit={editable} allowedAssignees={reachOutIds===null ? people : reachOutPeople.filter(person=>reachOutIds.includes(person.id))}
    /> }]}
  />;
}
