export interface StyleHubAsset {
  id: string;
  /** Rendering kind; independent of the team's editable Type label. */
  type: "image" | "video";
  assetName?: string;
  assetType?: string;
  displayName?: string;
  url: string;
  thumbnailUrl?: string | null;
  /** Permanent "anyone with the link" URL (never expires); relative to the dashboard origin for stored files. */
  shareUrl?: string | null;
  source: "Shopify" | "Internal Upload" | "External Link";
  fileName: string;
  date: string;
  tags: string[];
  vendor?: string;
  color?: string;
  byteSize?: number;
  isStoredInR2?: boolean;
  customColumns?: Record<string, string>;
}

export interface StyleHubStyle {
  id: string;
  /** Stable Shopify matching identity, never changed by Asset Name edits. */
  styleNo: string;
  productName: string;
  shopifyId?: string;
  storeLinks?: { store: string; url: string }[];
  /** Permanent page with every image and video of this style (never expires, no login). */
  shareUrl?: string | null;
  store: "TDO" | "WDO" | "KOS" | "IM";
  vendor?: string;
  colors?: string[];
  notes: string;
  shopifyStatus: "Dashboard Only" | "Shopify Product";
  assets: StyleHubAsset[];
}

export type AssetField = "name" | "type" | "created-at" | "vendor" | "color";

export const effectiveAssetName = (asset: StyleHubAsset, styleNumber?: string) => asset.assetName || styleNumber || asset.fileName;
export const effectiveAssetType = (asset: StyleHubAsset) => asset.assetType || asset.type;
