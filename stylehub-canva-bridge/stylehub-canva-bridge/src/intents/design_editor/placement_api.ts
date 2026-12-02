import { getDesignToken } from "@canva/design";
import { auth } from "@canva/user";
import type { PendingPlacement, PlacementClaim, PlacementSummary } from "./placement_types";

const REQUEST_TIMEOUT_MS = 20_000;

function backendUrl(path: string): string {
  if (!BACKEND_HOST) throw new Error("The StyleHub backend host is not configured");
  return new URL(path, BACKEND_HOST.endsWith("/") ? BACKEND_HOST : `${BACKEND_HOST}/`).toString();
}

async function credentials() {
  const [userToken, designTokenValue] = await Promise.all([auth.getCanvaUserToken(), getDesignToken()]);
  return { userToken, designToken: designTokenValue.token };
}

async function post<T>(path: string, body: Record<string, unknown>, sessionToken?: string): Promise<T> {
  const { userToken, designToken } = await credentials();
  const response = await fetch(backendUrl(path), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${userToken}`,
      "Content-Type": "application/json",
      ...(sessionToken ? { "X-Placement-Session": sessionToken } : {}),
    },
    body: JSON.stringify({ ...body, design_token: designToken }),
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { detail?: string };
    throw new Error(payload.detail || `StyleHub returned ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export async function discoverPendingPlacement(): Promise<PendingPlacement | null> {
  const data = await post<{
    request: null | {
      request_id: string;
      destination_title: string;
      asset_count: number;
      claim_capability: string;
      claim_capability_expires_at: string;
    };
  }>("api/v1/canva/sdk/placement-requests/pending/discover", {});
  if (!data.request) return null;
  return {
    requestId: data.request.request_id,
    destinationTitle: data.request.destination_title,
    assetCount: data.request.asset_count,
    claimCapability: data.request.claim_capability,
    claimCapabilityExpiresAt: data.request.claim_capability_expires_at,
  };
}

export async function claimPlacement(pending: PendingPlacement): Promise<PlacementClaim> {
  const data = await post<{
    request_id: string;
    session_token: string;
    session_expires_at: string;
    assets: {
      item_id: string; asset_id: string; filename: string; url: string;
      thumbnail_url: string; mime_type: PlacementClaim["assets"][number]["mimeType"];
      alt_text: string; ai_disclosure: "none" | "app_generated";
    }[];
  }>(`api/v1/canva/sdk/placement-requests/${encodeURIComponent(pending.requestId)}/claim`, { claim_token: pending.claimCapability });
  return {
    requestId: data.request_id,
    sessionToken: data.session_token,
    sessionExpiresAt: data.session_expires_at,
    assets: data.assets.map((asset) => ({
      itemId: asset.item_id, assetId: asset.asset_id, filename: asset.filename,
      url: asset.url, thumbnailUrl: asset.thumbnail_url, mimeType: asset.mime_type,
      altText: asset.alt_text, aiDisclosure: asset.ai_disclosure,
    })),
  };
}

export function startPlacementItem(claim: PlacementClaim, itemId: string, attemptId: string) {
  return post(`${itemPath(claim, itemId)}/start`, { attempt_id: attemptId }, claim.sessionToken);
}

export function reportPlacementItem(claim: PlacementClaim, itemId: string, attemptId: string, status: "placed" | "failed", error?: Error) {
  return post(`${itemPath(claim, itemId)}/result`, {
    attempt_id: attemptId, status,
    error_code: error ? "CANVA_INSERT_FAILED" : null,
    error_message: error ? sanitizeError(error.message) : null,
  }, claim.sessionToken);
}

export function finishPlacement(claim: PlacementClaim): Promise<PlacementSummary> {
  return post(`api/v1/canva/sdk/placement-requests/${encodeURIComponent(claim.requestId)}/finish`, {}, claim.sessionToken);
}

function itemPath(claim: PlacementClaim, itemId: string) {
  return `api/v1/canva/sdk/placement-requests/${encodeURIComponent(claim.requestId)}/items/${encodeURIComponent(itemId)}`;
}

export function sanitizeError(message: string): string {
  return message.replace(/https?:\/\/\S+/gi, "[URL]").replace(/bearer\s+\S+/gi, "Bearer [REDACTED]").slice(0, 1000);
}
