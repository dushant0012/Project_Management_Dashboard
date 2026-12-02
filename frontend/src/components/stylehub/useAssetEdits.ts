import { useRef } from "react";
import { styleHubRequest } from "../../lib/stylehubApi";
import type { AssetField, StyleHubAsset } from "../../lib/stylehubTypes";
import type { StyleHubCustomColumn } from "../../lib/stylehubMetadataApi";

export function useAssetEdits(
  patchAsset: (id: string, patch: (asset: StyleHubAsset) => StyleHubAsset) => void,
  requireFeature: (feature: string) => void,
) {
  const pending = useRef(new Set<string>());
  // A late catalog response must not undo an edit made while it was loading.
  const overlays = useRef(new Map<string, Partial<StyleHubAsset>>());
  const session = localStorage.getItem("tdo_token");
  const sessionRef = useRef(session);
  if (sessionRef.current !== session) {
    sessionRef.current = session;
    pending.current.clear();
    overlays.current.clear();
  }
  const apply = (id: string, patch: Partial<StyleHubAsset>) => {
    if (sessionRef.current !== session) return;
    const previous = overlays.current.get(id) || {};
    const next = { ...previous, ...patch, ...(patch.customColumns ? { customColumns: { ...previous.customColumns, ...patch.customColumns } } : {}) };
    overlays.current.set(id, next);
    patchAsset(id, asset => ({ ...asset, ...patch, ...(patch.customColumns ? { customColumns: { ...asset.customColumns, ...patch.customColumns } } : {}) }));
  };
  const save = async (asset: StyleHubAsset, field: AssetField, value: string, styleNumber: string) => {
    requireFeature(field === "vendor" ? "edit_vendor" : "edit_asset_fields");
    const lock = `${asset.id}:${field}`;
    if (pending.current.has(lock)) throw new Error("This field is already saving.");
    const key = field === "name" ? "assetName" : field === "type" ? "assetType" : field === "created-at" ? "date" : field;
    const next = field === "name" ? value.trim() || styleNumber
      : field === "type" ? value.trim() || asset.type
      : field === "created-at" ? value + (asset.date.slice(10) || "T00:00:00") : value.trim();
    const before = overlays.current.get(asset.id)?.[key] ?? asset[key];
    pending.current.add(lock);
    apply(asset.id, { [key]: next });
    try {
      const bodyKey = field === "name" ? "name" : field === "type" ? "asset_type" : field === "created-at" ? "date" : field;
      const saved = await styleHubRequest<Partial<StyleHubAsset>>(`/assets/${encodeURIComponent(asset.id)}/${field}`, { method: "PUT", body: JSON.stringify({ [bodyKey]: value }) });
      apply(asset.id, { [key]: saved[key] ?? next });
    } catch (error) {
      apply(asset.id, { [key]: before });
      throw error;
    } finally { if (sessionRef.current === session) pending.current.delete(lock); }
  };
  const saveCustom = async (asset: StyleHubAsset, column: StyleHubCustomColumn, value: string) => {
    requireFeature("edit_asset_fields");
    const lock = `${asset.id}:custom:${column.id}`;
    if (pending.current.has(lock)) throw new Error("This field is already saving.");
    const previous = overlays.current.get(asset.id)?.customColumns?.[column.key] ?? asset.customColumns?.[column.key] ?? "";
    pending.current.add(lock);
    apply(asset.id, { customColumns: { [column.key]: value } });
    try {
      const saved = await styleHubRequest<{ customColumns: Record<string, string> }>(`/assets/${encodeURIComponent(asset.id)}/custom-columns/${column.id}`, { method: "PUT", body: JSON.stringify({ value }) });
      apply(asset.id, { customColumns: { [column.key]: saved.customColumns?.[column.key] ?? value } });
    } catch (error) {
      apply(asset.id, { customColumns: { [column.key]: previous } });
      throw error;
    } finally { if (sessionRef.current === session) pending.current.delete(lock); }
  };
  const mergeAsset = (asset: StyleHubAsset) => {
    const patch = overlays.current.get(asset.id);
    return patch ? { ...asset, ...patch, customColumns: { ...asset.customColumns, ...patch.customColumns } } : asset;
  };
  return { save, saveCustom, mergeAsset };
}
