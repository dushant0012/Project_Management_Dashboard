import { useSyncExternalStore } from "react";
import type { MasterLook } from "../../../lib/masterShared";

/**
 * The AI audit template's own design draft: while its Customize is open, the pages linked to it
 * (the audit template page, SEO, Customer Service, Ads) show the draft live. Separate from the AI master template's draft.
 */
let draft: MasterLook | null = null;
const listeners = new Set<() => void>();
export function setAuditV2Draft(value: MasterLook | null) {
  draft = value;
  listeners.forEach((listener) => listener());
}
export function useAuditV2Draft() {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => draft);
}

/** The pages that show the AI audit template's design (not the AI master template's). */
export const AUDIT_V2_PAGES = ["/audit-template-v2", "/v2/seo", "/v2/customer-service", "/v2/ads"];
/** Old sidebar links that now show the same pages (SEOPage, AdsPage), so they get the same design. */
export const AUDIT_V2_ALIASES = ["/seo", "/ads"];
