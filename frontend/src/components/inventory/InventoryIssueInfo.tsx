import { ClipboardCheck, Clock3, Package, Users } from "lucide-react";
import { InventoryInfoGrid, type InventoryInfoSection } from "./InventoryRowDetails";
import { TeamField } from "./InventoryItemInfo";
import { StateBadge } from "./presentation";

export function InventoryIssueInfo({ row, headers, customFields, canEdit, onSave }: {
  row: Record<string, string>; headers: string[]; customFields: string[]; canEdit: boolean;
  onSave: (header: string, value: string) => Promise<void>;
}) {
  const groups = [
    { title: "Check details", icon: <ClipboardCheck size={16} />, keys: ["Issue", "Status", "Check type", "Owner", "Checked quantity", "Next action", "Evidence"] },
    { title: "Follow-up and dates", icon: <Clock3 size={16} />, keys: ["Follow-up", "Opened", "Updated"] },
    { title: "Item and references", icon: <Package size={16} />, keys: ["Style", "SKU", "Store", "Brand", "Item reference", "Issue reference"] },
  ];
  const sections: InventoryInfoSection[] = groups.map(group => ({ title: group.title, icon: group.icon,
    fields: group.keys.filter(key => headers.includes(key)).map(label => ({ label,
      value: label === "Status" && row[label] ? <StateBadge warning={/flag|open|pending|check/i.test(row[label])}>{row[label]}</StateBadge> : row[label],
      wide: ["Issue", "Next action", "Evidence"].includes(label),
      kind: /reference$/.test(label) ? "reference" : label === "Checked quantity" && row[label] !== "Unconfirmed" ? "quantity" : undefined,
    })),
  }));
  const fields = customFields.filter(label => headers.includes(label));
  if (fields.length) sections.push({ title: "Team fields", icon: <Users size={16} />, fields: fields.map(label => ({ label,
    value: <TeamField label={label} value={row[label] || ""} canEdit={canEdit} save={value => onSave(label, value)} />,
  })) });
  return <div className="inventory-issue-info"><InventoryInfoGrid sections={sections} /></div>;
}
