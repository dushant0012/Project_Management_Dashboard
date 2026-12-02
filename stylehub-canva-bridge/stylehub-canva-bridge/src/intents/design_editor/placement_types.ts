import type { BridgeImage } from "./bridge";

export type PlacementAsset = BridgeImage & {
  itemId: string;
  assetId: string;
  filename: string;
};

export type PlacementClaim = {
  requestId: string;
  sessionToken: string;
  sessionExpiresAt: string;
  assets: PlacementAsset[];
};

export type PendingPlacement = {
  requestId: string;
  destinationTitle: string;
  assetCount: number;
  claimCapability: string;
  claimCapabilityExpiresAt: string;
};

export type PlacementSummary = {
  request_id: string;
  status: string;
  total: number;
  placed: number;
  failed: number;
  ambiguous: number;
  skipped: number;
};
