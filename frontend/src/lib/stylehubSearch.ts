import { effectiveAssetName, effectiveAssetType, type StyleHubAsset, type StyleHubStyle } from "./stylehubTypes";

export function matchesExactStyleHubStyle(style: StyleHubStyle, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || style.styleNo.trim().toLowerCase() === needle;
}

export function matchesStyleHubAsset(style: StyleHubStyle, asset: StyleHubAsset, query: string): boolean {
  const needle = query.trim().toLowerCase();
  const names = [style.styleNo, style.productName, effectiveAssetName(asset, style.styleNo)];
  if (/^\d+$/.test(needle)) return names.some(value => value?.toLowerCase().includes(needle));
  // Generated asset IDs can contain another style number by coincidence.
  return [style.styleNo, style.productName, style.store, effectiveAssetName(asset, style.styleNo),
    effectiveAssetType(asset), asset.vendor || style.vendor, asset.date, asset.fileName, asset.source,
    ...Object.values(asset.customColumns || {}), ...asset.tags]
    .some(value => value?.toLowerCase().includes(needle));
}

export function filterNumericStyleHubResults(styles: StyleHubStyle[], query: string): StyleHubStyle[] {
  const needle = query.trim().toLowerCase();
  if (!/^\d+$/.test(needle)) return styles;
  return styles.flatMap(style => {
    if ([style.styleNo, style.productName].some(value => value.toLowerCase().includes(needle))) return [style];
    const assets = style.assets.filter(asset => matchesStyleHubAsset(style, asset, needle));
    return assets.length ? [{ ...style, assets }] : [];
  });
}
