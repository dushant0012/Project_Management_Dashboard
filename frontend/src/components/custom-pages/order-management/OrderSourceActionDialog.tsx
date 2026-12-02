import { useState } from "react";
import { AlertTriangle, ChevronDown, ExternalLink } from "lucide-react";
import { CustomDropdown } from "../../ui/CustomDropdown";
import { EmojiLibraryPicker } from "../EmojiLibraryPicker";
import { OrderDialog } from "./OrderDialog";
import { orderManagementApi, type OrderDashboard, type OrderQueue } from "./orderManagementApi";
import { errorMessage, safeSheetLink } from "./orderManagementHelpers";

type Props = {
  action: "item" | "column" | "connection";
  pageId: string;
  dashboard: OrderDashboard;
  queue: OrderQueue;
  queueChoices?: OrderQueue[];
  initialGroup?: string;
  onSaved: (dashboard: OrderDashboard) => void;
  onClose: () => void;
};

type ColumnType = "dropdown" | "text" | "boolean" | "emoji" | "color" | "date" | "url";
const COLUMN_TYPES: Array<{ value: ColumnType; label: string }> = [
  { value: "dropdown", label: "Dropdown" }, { value: "text", label: "Text" },
  { value: "boolean", label: "Checkbox" }, { value: "emoji", label: "Emoji" },
  { value: "color", label: "Color" }, { value: "date", label: "Date" },
  { value: "url", label: "URL" },
];

export function OrderSourceActionDialog({ action, pageId, dashboard, queue, queueChoices, initialGroup, onSaved, onClose }: Props) {
  // Keep the target workbook captured when the dialog opened, even if another user reconnects it.
  const [originalUrl] = useState(dashboard.page.sheet_url);
  const [sheetUrl, setSheetUrl] = useState(originalUrl);
  const choices = queueChoices?.length ? queueChoices : [queue];
  const [queueName, setQueueName] = useState(queue.name);
  const activeQueue = choices.find(item => item.name === queueName) || queue;
  const [group, setGroup] = useState(activeQueue.groups.includes(initialGroup || "") ? initialGroup || "" : activeQueue.groups[0] || "");
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [columnType, setColumnType] = useState<ColumnType>("dropdown");
  const [optionText, setOptionText] = useState("");
  const [initialValue, setInitialValue] = useState("");
  const [emojiLibraryOpen, setEmojiLibraryOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const fields = activeQueue.fields_by_group?.[group] || activeQueue.fields;
  const itemQueue = activeQueue.name === "Pickups" || activeQueue.name === "Pick List";
  const skuField = fields.includes("SKU") ? "SKU" : fields.includes("Column A") ? "Column A" : "";
  const requiredFields = itemQueue ? ["Order #", skuField].filter(Boolean) : ["Order #"];
  const columnOptions = Array.from(new Set(optionText.split(/[,\n]/).map(value => value.trim()).filter(Boolean))).slice(0, 100);
  const dirty = action === "connection" ? sheetUrl !== originalUrl : action === "column" ? Boolean(name.trim()) : Object.values(values).some(Boolean);
  const close = () => { if (!saving && (!dirty || window.confirm("Discard these unsaved changes?"))) onClose(); };
  const chooseQueue = (nextName: string) => {
    const next = choices.find(item => item.name === nextName) || activeQueue;
    setQueueName(next.name);
    setGroup(next.groups[0] || "");
    setValues({});
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setError("");
    try {
      const next = action === "connection"
        ? await orderManagementApi.connect(pageId, sheetUrl.trim(), originalUrl)
        : action === "column"
          ? await orderManagementApi.addColumn(pageId, { queue: activeQueue.name, group, name: name.trim(), column_type: columnType, options: columnType === "dropdown" ? columnOptions : [], initial_value: columnType === "dropdown" && !columnOptions.includes(initialValue) ? "" : initialValue, expected_sheet_url: originalUrl })
          : await orderManagementApi.addRow(pageId, { queue: activeQueue.name, group, values: Object.fromEntries(fields.filter(field => values[field]?.trim()).map(field => [field, values[field]])), expected_sheet_url: originalUrl });
      onSaved(next); onClose();
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setSaving(false); }
  };
  const valid = action === "connection" ? Boolean(safeSheetLink(sheetUrl.trim())) && sheetUrl.trim() !== originalUrl : action === "column" ? Boolean(name.trim()) : requiredFields.every(field => values[field]?.trim());
  const title = action === "connection" ? "Orders data source" : action === "column" ? `Add source column to ${activeQueue.name}` : `Add row to ${activeQueue.name}`;
  const link = safeSheetLink(originalUrl);

  return <OrderDialog title={title} onClose={close} description={action === "connection" ? "Connect a workbook containing Pickups, Pick List, RF Hold Orders and RISKEY. Only these four tabs are read." : "This change is written to the connected Google Sheet. Team work remains separate."}>
    <form onSubmit={event => void save(event)} className="space-y-4">
      {action === "connection" ? <>
        {link && <a href={link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm text-dark-accent hover:underline">Open current workbook <ExternalLink size={14} /></a>}
        <label className="block text-sm font-medium">Google Sheet URL<input type="url" required value={sheetUrl} onChange={event => setSheetUrl(event.target.value)} disabled={saving} className="input-field mt-1.5 w-full" placeholder="https://docs.google.com/spreadsheets/d/…/edit" /></label>
        <p className="text-sm leading-6 text-dark-text2">The replacement is checked before switching. Notes and assignments stay with their original workbook; connecting it again restores that work. Share the sheet with the configured Google service account; source edits also require Editor access.</p>
      </> : <>
        {choices.length > 1 && action === "item" && <label className="block text-sm font-medium">Sheet<select className="input-field mt-1.5 w-full" value={activeQueue.name} disabled={saving} onChange={event => chooseQueue(event.target.value)}>{choices.map(item => <option key={item.name} value={item.name}>{item.name === "RISKEY" ? "RF & risky · RISKEY" : item.name === "RF Hold Orders" ? "RF & risky · RF Hold" : item.name}</option>)}</select></label>}
        {activeQueue.groups.length > 0 && <label className="block text-sm font-medium">Group<select className="input-field mt-1.5 w-full" value={group} disabled={saving} onChange={event => { setGroup(event.target.value); setValues({}); }}>{activeQueue.groups.map(value => <option key={value}>{value}</option>)}</select></label>}
        {action === "column" ? <>
          <label className="block text-sm font-medium">Column name<input className="input-field mt-1.5 w-full" value={name} onChange={event => setName(event.target.value)} maxLength={80} required disabled={saving} /></label>
          <label className="block text-sm font-medium">Type<CustomDropdown value={columnType} disabled={saving} onChange={value => { setColumnType(value as ColumnType); setInitialValue(""); setEmojiLibraryOpen(false); }} options={COLUMN_TYPES} className="mt-1.5 w-full" /></label>
          {columnType === "dropdown" && <><label className="block text-sm font-medium">Dropdown values<textarea value={optionText} onChange={event => setOptionText(event.target.value)} disabled={saving} className="input-field mt-1.5 min-h-24 w-full py-2" placeholder={"Open\nWaiting\nComplete"} /></label>{columnOptions.length > 0 && <label className="block text-sm font-medium">Initial value<CustomDropdown value={initialValue} disabled={saving} onChange={setInitialValue} options={[{ value: "", label: "Leave existing rows empty" }, ...columnOptions.map(value => ({ value, label: value }))]} className="mt-1.5 w-full" /></label>}</>}
          {columnType === "emoji" && <div><span className="block text-sm font-medium">Initial emoji</span><button type="button" disabled={saving} onClick={() => setEmojiLibraryOpen(open => !open)} className="input-field mt-1.5 flex h-10 w-full items-center justify-between px-3 text-left text-xs"><span>{initialValue ? <><span className="mr-2 text-base">{initialValue}</span>Apply to existing rows</> : "Choose an optional emoji"}</span><ChevronDown size={13} /></button>{emojiLibraryOpen && <div className="mt-2 overflow-hidden rounded-lg border border-dark-border"><EmojiLibraryPicker height={230} onSelect={emoji => { setInitialValue(emoji); setEmojiLibraryOpen(false); }} /></div>}{initialValue && <button type="button" onClick={() => setInitialValue("")} className="btn-secondary mt-2 w-full">Reset emoji</button>}</div>}
          {columnType === "color" && <div><span className="block text-sm font-medium">Initial color</span><label className="mt-1.5 flex cursor-pointer items-center gap-3 rounded-md border border-dark-border bg-dark-bg px-3 py-2"><input type="color" value={/^#[0-9a-f]{6}$/i.test(initialValue) ? initialValue : "#6366F1"} disabled={saving} onChange={event => setInitialValue(event.target.value.toUpperCase())} className="h-8 w-11 cursor-pointer border-0 bg-transparent p-0" /><span className="text-xs font-semibold tabular-nums text-dark-text2">{initialValue || "Choose an optional color"}</span></label>{initialValue && <button type="button" onClick={() => setInitialValue("")} className="btn-secondary mt-2 w-full">Reset color</button>}</div>}
          {columnType === "boolean" && <label className="block text-sm font-medium">Initial value<CustomDropdown value={initialValue} disabled={saving} onChange={setInitialValue} options={[{ value: "", label: "Leave existing rows empty" }, { value: "true", label: "Checked" }, { value: "false", label: "Unchecked" }]} className="mt-1.5 w-full" /></label>}
          {columnType === "date" && <label className="block text-sm font-medium">Initial value<input type="date" value={initialValue} onChange={event => setInitialValue(event.target.value)} disabled={saving} className="input-field mt-1.5 w-full" /></label>}
          {columnType === "url" && <label className="block text-sm font-medium">Initial value<input type="url" value={initialValue} onChange={event => setInitialValue(event.target.value)} disabled={saving} className="input-field mt-1.5 w-full" placeholder="https://example.com" /></label>}
          {columnType === "text" && <label className="block text-sm font-medium">Initial value<input value={initialValue} onChange={event => setInitialValue(event.target.value)} disabled={saving} className="input-field mt-1.5 w-full" placeholder="Optional" /></label>}
          <p className="text-sm text-dark-text2">The backend checks whether this layout can safely accept the column. Existing headings, other groups and formulas are preserved.</p>
        </> : <div className="grid gap-3 sm:grid-cols-2">{fields.map(field => {
          const options = activeQueue.dropdown_options?.[field] || [];
          const required = requiredFields.includes(field);
          return <label key={field} className={`block text-sm font-medium ${/notes|flagged|follow|warning|review/i.test(field) ? "sm:col-span-2" : ""}`}>{field}{required ? " *" : ""}
          {options.length ? <select className="input-field mt-1.5 w-full" value={values[field] || ""} required={required} disabled={saving} onChange={event => setValues(current => ({ ...current, [field]: event.target.value }))}><option value="">{required ? "Select…" : "—"}</option>{options.map(option => <option key={option}>{option}</option>)}</select>
            : /notes|flagged|follow|warning|review/i.test(field) ? <textarea className="input-field mt-1.5 w-full py-2" rows={2} maxLength={20000} required={required} value={values[field] || ""} onChange={event => setValues(current => ({ ...current, [field]: event.target.value }))} disabled={saving} />
            : <input className="input-field mt-1.5 w-full" maxLength={20000} required={required} value={values[field] || ""} onChange={event => setValues(current => ({ ...current, [field]: event.target.value }))} disabled={saving} />}
        </label>;
        })}</div>}
        {action === "item" && <p className="text-xs leading-5 text-dark-text2">{itemQueue ? "Order # and SKU are required." : "Order # is required."} Leave unavailable values blank. New entries are checked for duplicates before they are added.</p>}
      </>}
      {error && <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-500"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{error}</p>}
      <footer className="flex justify-end gap-2 border-t border-dark-border pt-4"><button type="button" className="btn-secondary" onClick={close} disabled={saving}>Cancel</button><button type="submit" className="btn-primary" disabled={saving || !valid}>{saving ? "Saving…" : action === "connection" ? "Validate and connect" : action === "column" ? "Add source column" : "Add to sheet"}</button></footer>
    </form>
  </OrderDialog>;
}
