import type { PipelineStage } from "./api";

export interface StagePresentation {
  summary: string;
  reason: string | null;
  nextAction: string;
  attemptedAt: string | null;
  currentVendor: string | null;
  details: Array<{ label: string; value: number }>;
}

const copy = {
  freshdesk: {
    running: "Finding the latest verified vendor attachment.",
    pending: "Waiting for the Freshdesk lookup to start.",
    skipped: "Not run because an earlier step did not finish.",
    success: "The latest vendor attachment is ready.",
    partial: "Some vendor attachments could not be prepared.",
    cancelled: "Freshdesk processing was stopped.",
    next: "Check the vendor email and latest ticket, then retry.",
  },
  parse: {
    running: "Viktor is parsing the attachment into normalized JSON.",
    pending: "Waiting for a Freshdesk attachment.",
    skipped: "Not run because the attachment step did not finish.",
    success: "Viktor JSON is ready for Shopify verification.",
    partial: "Some attachments could not be converted to Viktor JSON.",
    cancelled: "Viktor JSON processing was stopped.",
    next: "Review the file mapping and retry.",
  },
  shopify: {
    running: "Verifying Viktor JSON with Shopify before database commit.",
    pending: "Waiting for staged Viktor JSON.",
    skipped: "Not run because parsing did not finish.",
    success: "Shopify verification completed and database records were committed.",
    partial: "Some JSON files could not be verified or committed.",
    cancelled: "Shopify verification was stopped.",
    next: "Check the Shopify connection and retry.",
  },
} satisfies Record<PipelineStage["id"], Record<string, string>>;

const detailKeys: Record<PipelineStage["id"], Array<[string, string]>> = {
  freshdesk: [["vendors_checked", "Vendors checked"], ["downloaded", "Downloaded"], ["duplicates", "Reused"], ["not_found", "Not found"], ["failed", "Failed"]],
  parse: [["checked", "Files checked"], ["parsed", "JSON created"], ["reused", "JSON reused"], ["failed", "Failed"]],
  shopify: [["records_checked", "Records verified"], ["records_total", "Total records"], ["chunks_completed", "Chunks completed"], ["chunks_total", "Total chunks"], ["committed", "Committed"], ["failed", "Failed"]],
};

function failedReason(stage: PipelineStage): string {
  const rawError = String(stage.error || "").trim();
  const error = rawError.toLowerCase();
  if (error.includes("viktor integration gateway is rate-limited")) return "Viktor's integration gateway is temporarily rate-limited (HTTP 429).";
  if (stage.id === "freshdesk") {
    const failureCode = String(stage.details?.failure_code || "");
    const failureReason = String(stage.details?.failure_reason || "").trim();
    if (["missing_vendor_email", "no_tickets", "no_attachments", "unsupported_attachments", "sender_mismatch", "inbox_mismatch", "not_inventory_ticket", "download_failed", "freshdesk_api_error"].includes(failureCode) && failureReason.length <= 500) return failureReason;
    if (/^Freshdesk validation failed: email [^@\s:]+@[^@\s:]+\.[^@\s:]+: [^\r\n]{1,240}$/i.test(rawError)) return rawError;
    const legacyEmail = rawError.match(/[?&]email=([^&\s]+)/i)?.[1];
    if (legacyEmail && error.includes("400 client error") && error.includes("freshdesk.com/api/v2/tickets")) {
      try {
        const email = decodeURIComponent(legacyEmail);
        if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return `Freshdesk rejected vendor email ${email}: no matching Freshdesk contact was found.`;
      } catch { /* malformed legacy URL; use the safe fallback below */ }
    }
    if (error.includes("sender email") || error.includes("verified email")) return "No verified vendor email is configured.";
    if (error.includes("attachment") || error.includes("ticket")) return "No supported attachment was found on the latest Freshdesk ticket.";
    if (error.includes("config") || error.includes("api key") || error.includes("auth")) return "The Freshdesk connection is not configured or could not be authenticated.";
    return "The latest Freshdesk attachment could not be downloaded.";
  }
  if (stage.id === "parse") {
    if (error.includes("column") || error.includes("header") || error.includes("mapping") || error.includes("confidence")) return "The attachment columns could not be mapped.";
    if (error.includes("api key") || error.includes("not configured")) return "Viktor parsing is not configured.";
    return "The attachment could not be converted to Viktor JSON.";
  }
  if (/^Shopify request failed: [^\r\n]{1,300}$/i.test(rawError)) return rawError;
  if (error.includes("auth") || error.includes("credential") || error.includes("access token")) return "The Shopify connection could not be authenticated.";
  if (error.includes("timeout") || error.includes("timed out") || error.includes("rate limit")) return "Shopify did not respond in time.";
  const blocked = rawError.match(/(?:Source file \d+: )?(Viktor JSON has \d+ blocked change\(s\): [^\r\n]{1,300})/i)?.[1];
  if (blocked) return blocked;
  return "The Shopify verification and database commit could not be completed.";
}

function failedNextAction(stage: PipelineStage): string {
  if (String(stage.error || "").toLowerCase().includes("viktor integration gateway is rate-limited")) return "Wait a few minutes, then retry this stage.";
  if (stage.id !== "freshdesk") return copy[stage.id].next;
  switch (stage.details?.failure_code) {
    case "no_attachments": return "Open the latest Freshdesk ticket and confirm the vendor attached a file.";
    case "unsupported_attachments": return "Ask the vendor for a CSV, XLS, XLSX, or PDF inventory file.";
    case "not_inventory_ticket": return "Open Freshdesk and confirm the latest attachment is on an inventory, stock, SKU, quantity, catalogue, line-sheet, or price-list ticket.";
    case "download_failed": return "Freshdesk could not deliver the selected attachment to Viktor. Wait for any rate limit to clear, then retry this stage.";
    case "freshdesk_api_error": return "Check the Freshdesk connection or wait for its rate limit to clear, then retry this stage.";
    case "sender_mismatch": return "Correct the configured vendor email, then retry this stage.";
    case "inbox_mismatch": return "Verify the ticket was sent to a configured Vendor Coverage inbox, then retry.";
    default: return copy.freshdesk.next;
  }
}

export function presentPipelineStage(stage: PipelineStage): StagePresentation {
  const stageCopy = copy[stage.id];
  const details = detailKeys[stage.id].flatMap(([key, label]) => {
    const value = stage.details?.[key];
    return typeof value === "number" && Number.isFinite(value) ? [{ label, value }] : [];
  });
  const summary = stage.status === "failed"
    ? `${stage.label} failed.`
    : stage.status === "cancelled"
      ? `${stage.label} was stopped.`
    : stageCopy[stage.status] || stageCopy.pending;
  return {
    summary,
    reason: stage.status === "failed" ? failedReason(stage) : stage.status === "partial" ? stageCopy.partial : null,
    nextAction: stage.status === "success" ? "No action needed." : stage.status === "running" ? "Keep this page open while the step runs." : stage.status === "pending" ? "Wait for the previous step to finish." : stage.status === "failed" ? failedNextAction(stage) : stage.status === "cancelled" ? "Resume this stage when you are ready." : stageCopy.next,
    attemptedAt: stage.completed_at || stage.started_at || null,
    currentVendor: typeof stage.details?.current_vendor === "string" && stage.details.current_vendor.trim() ? stage.details.current_vendor.trim() : null,
    details,
  };
}

export function placeStagePopover(
  anchor: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width">,
  box: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  const gap = 8;
  const edge = 8;
  const width = Math.min(box.width, Math.max(0, viewport.width - edge * 2));
  const left = Math.max(edge, Math.min(anchor.left + anchor.width / 2 - width / 2, viewport.width - width - edge));
  const below = anchor.bottom + gap;
  const top = below + box.height <= viewport.height - edge
    ? below
    : Math.max(edge, anchor.top - box.height - gap);
  return { left, top, width };
}
