import { useEffect, useState } from "react";
import { Boxes, Link2, Package, ShieldCheck, Users } from "lucide-react";
import type { InventoryDetail, InventoryItem } from "../../lib/inventoryWorkspaceApi";
import { WorkspaceRecordSkeleton } from "../loading/SopWorkspaceSkeletons";
import { InventoryInfoGrid, type InventoryInfoSection } from "./InventoryRowDetails";
import { buttonClass, inputClass, StateBadge } from "./presentation";

export function TeamField({ label, value, canEdit, save }: { label: string; value: string; canEdit: boolean; save: (value: string) => Promise<void> }) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(value), [value]);
  if (!canEdit) return <span>{value || "Not recorded"}</span>;
  return <div><input aria-label={label} maxLength={2000} className={`${inputClass} w-full`} value={draft} disabled={busy}
    onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
    onBlur={() => { if (draft === value || busy) return; setBusy(true); setError(""); void save(draft).catch(err => setError(err instanceof Error ? err.message : "Could not save field")).finally(() => setBusy(false)); }} />
    {error && <p role="alert" className="text-xs text-red-600">{error}</p>}</div>;
}

export function InventoryItemInfo({ item, row, headers, customFields, canEdit, error, onRetry, onSave }: {
  item?: InventoryDetail | InventoryItem; row: Record<string, string>; headers: string[]; customFields: string[]; canEdit: boolean;
  error?: string; onRetry: () => void; onSave: (header: string, value: string) => Promise<void>;
}) {
  const groups = [
    { title: "Item identity", icon: <Package size={16} />, keys: ["Style", "SKU", "Store", "Brand", "Size", "Color", "Item reference", "Product ID", "Variant ID"] },
    { title: "Stock and verification", icon: <ShieldCheck size={16} />, keys: ["Status", "Route", "Warehouse available", "On hand", "Committed", "Incoming", "Unavailable", "Vendor reported", "Stock updated"] },
    { title: "Shared stock", icon: <Link2 size={16} />, keys: ["Primary stock item"] },
  ];
  const quantityFields = new Set(["Warehouse available", "On hand", "Committed", "Incoming", "Unavailable", "Vendor reported"]);
  const sections: InventoryInfoSection[] = groups.map(group => ({ title: group.title, icon: group.icon, fields: group.keys.filter(key => headers.includes(key)).map(label => ({ label,
    value: label === "Status" && row[label] ? <StateBadge warning={/confirmation|required/i.test(row[label])}>{row[label]}</StateBadge> : row[label],
    kind: quantityFields.has(label) ? "quantity" : /reference| ID$|Primary stock item/.test(label) ? "reference" : undefined,
    wide: label === "Primary stock item",
  })) }));
  const teamFields = customFields.filter(label => headers.includes(label));
  if (teamFields.length) sections.push({ title: "Team fields", icon: <Users size={16} />, fields: teamFields.map(label => ({ label, value: <TeamField label={label} value={row[label] || ""} canEdit={canEdit} save={value => onSave(label, value)} /> })) });
  return <div className="inventory-item-info">
    {error && <div className="inventory-dialog-error" role="alert">{error}<button type="button" className={buttonClass} onClick={onRetry}>Retry item details</button></div>}
    {!item ? (!error && <WorkspaceRecordSkeleton name="inventory item" />) : <>
      <div className="inventory-item-info-hero"><span className="inventory-item-info-image">{item.image_url?.startsWith("https://") ? <img src={item.image_url} alt="" /> : <Package size={22} aria-hidden="true" />}</span>
        <div className="inventory-item-info-heading"><h3>{item.style || item.sku || "Inventory item"}</h3><p>{item.brand || "Brand not recorded"}</p>
          <div className="inventory-item-info-chips">{item.store_name && <span className="inventory-item-info-store"><Boxes size={12} aria-hidden="true" />{item.store_name}</span>}{row.Size && <span>Size <strong>{row.Size}</strong></span>}{row.Color && <span>Color <strong>{row.Color}</strong></span>}</div>
        </div>
        {row.Status && <div className="inventory-item-info-state"><StateBadge warning={/confirmation|required/i.test(row.Status)}>{row.Status}</StateBadge>{row["Stock updated"] && <span>Stock updated {row["Stock updated"]}</span>}</div>}
      </div>
      <InventoryInfoGrid sections={sections} />
    </>}
  </div>;
}
