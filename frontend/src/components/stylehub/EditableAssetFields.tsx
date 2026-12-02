import { useEffect, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { styleHubMetadataApi, type StyleHubCustomColumn } from "../../lib/stylehubMetadataApi";
import type { AssetField, StyleHubAsset } from "../../lib/stylehubTypes";
import { DateField } from "../customer-master/DateTimePickers";
import { InlineAssetText } from "./InlineAssetText";
import { StyleHubColorCombo, StyleHubOptionCombo, StyleHubVendorCombo } from "./StyleHubOptionCombo";
import { StyleHubAddColumn, StyleHubCustomColumnCell, STYLEHUB_COLUMNS_CHANGED } from "./StyleHubCustomColumns";

export function EditableAssetFields({ asset, styleNumber, styleId, vendor, colors, tagField, canEditFields, canEditVendor, onSave, onCustomValue }: {
  asset: StyleHubAsset; styleNumber: string; styleId: string; vendor?: string; colors?: string[]; tagField?: ReactNode;
  canEditFields: boolean; canEditVendor: boolean; onSave: (field: AssetField, value: string) => Promise<void>;
  onCustomValue?: (asset: StyleHubAsset, column: StyleHubCustomColumn, value: string) => Promise<void>;
}) {
  const [dateSaving, setDateSaving] = useState(false);
  const [dateError, setDateError] = useState("");
  const labelClass = "mb-1 block text-[10px] font-semibold text-dark-text2";
  return <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
    <div className="min-w-0"><span className={labelClass}>Asset Name</span>
      <InlineAssetText value={asset.assetName || styleNumber} placeholder={styleNumber} label="asset name" canEdit={canEditFields} onSave={value => onSave("name", value)} />
    </div>
    <div className="min-w-0"><span className={labelClass}>Vendor Name</span>
      <StyleHubVendorCombo styleId={styleId} value={asset.vendor || vendor || ""} canEdit={canEditVendor} onSave={value => onSave("vendor", value)} />
    </div>
    <div className="min-w-0"><span className={labelClass}>Type</span>
      <StyleHubOptionCombo kind="asset-types" value={asset.assetType || (asset.type === "image" ? "Image" : "Video")} canEdit={canEditFields} onSave={value => onSave("type", value)} />
    </div>
    <div className="min-w-0"><label className={labelClass} htmlFor={`asset-date-${asset.id}`}>Created at</label>
      <DateField portal id={`asset-date-${asset.id}`} value={asset.date.slice(0, 10)} disabled={!canEditFields || dateSaving}
        onChange={async value => { if (!canEditFields || dateSaving) return; setDateSaving(true); setDateError(""); try { await onSave("created-at", value); } catch (reason) { setDateError(reason instanceof Error ? reason.message : "Could not save date"); } finally { setDateSaving(false); } }} />
      {dateError && <p role="alert" className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{dateError}</p>}
    </div>
    <div className="min-w-0"><span className={labelClass}>Color</span>
      <StyleHubColorCombo value={asset.color || ""} colors={colors || []} canEdit={canEditFields} onSave={value => onSave("color", value)} />
    </div>
    {tagField && <div className="min-w-0"><span className={labelClass}>Tags</span>{tagField}</div>}
    {onCustomValue && <AssetCustomFields asset={asset} canEdit={canEditFields} onSave={onCustomValue} />}
  </div>;
}

/** Extra title + value fields. They are Pic Bank custom columns, so each one also appears in the sheet. */
function AssetCustomFields({ asset, canEdit, onSave }: {
  asset: StyleHubAsset; canEdit: boolean; onSave: (asset: StyleHubAsset, column: StyleHubCustomColumn, value: string) => Promise<void>;
}) {
  const [columns, setColumns] = useState<StyleHubCustomColumn[]>([]);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    styleHubMetadataApi.listColumns(version > 0).then(({ columns }) => { if (active) { setColumns(columns); setError(""); } })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Could not load fields"); });
    return () => { active = false; };
  }, [version]);
  useEffect(() => {
    const reload = () => setVersion(value => value + 1);
    window.addEventListener(STYLEHUB_COLUMNS_CHANGED, reload);
    return () => window.removeEventListener(STYLEHUB_COLUMNS_CHANGED, reload);
  }, []);
  const [removing, setRemoving] = useState<StyleHubCustomColumn | null>(null);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    if (!removing || busy) return;
    setBusy(true); setError("");
    try {
      await styleHubMetadataApi.archiveColumn(removing.id);
      setColumns(current => current.filter(item => item.id !== removing.id));
      window.dispatchEvent(new Event(STYLEHUB_COLUMNS_CHANGED));
      setRemoving(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not delete field"); setRemoving(null); }
    finally { setBusy(false); }
  };
  const labelClass = "mb-1 block min-w-0 truncate text-[10px] font-semibold text-dark-text2";
  return <>
    {columns.map(column => <div key={column.id} className="group min-w-0">
      <div className="flex items-center gap-1"><span className={labelClass} title={column.label}>{column.label}</span>
        {canEdit && <button type="button" onClick={() => setRemoving(column)} aria-label={`Delete ${column.label} field`} title="Delete field"
          className="mb-1 ml-auto grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded text-dark-text3 opacity-0 transition-opacity duration-150 hover:bg-rose-500/10 hover:text-rose-600 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-dark-accent group-hover:opacity-100 dark:hover:text-rose-400"><Trash2 size={12} /></button>}
      </div>
      <StyleHubCustomColumnCell column={column} value={asset.customColumns?.[column.key] || ""} canEdit={canEdit} onSave={value => onSave(asset, column, value)} />
    </div>)}
    {error && <p role="alert" className="text-[11px] text-rose-600 dark:text-rose-400 sm:col-span-2">{error}</p>}
    <ConfirmDialog open={removing !== null} title={`Delete the ${removing?.label ?? ""} field?`} detail="It is also a Pic Bank sheet column, so it disappears from the sheet for everyone. Saved values are kept, and an admin can restore it from Settings → Recycle Bin." confirmLabel="Yes, delete" cancelLabel="No" busy={busy} busyLabel="Deleting..." canConfirm={canEdit}
      onConfirm={() => { void remove(); }} onCancel={() => { if (!busy) setRemoving(null); }} />
    {canEdit && <div className="sm:col-span-2"><StyleHubAddColumn noun="field" canEdit={canEdit} onCreated={column => setColumns(current => [...current.filter(item => item.id !== column.id), column])} /></div>}
  </>;
}
