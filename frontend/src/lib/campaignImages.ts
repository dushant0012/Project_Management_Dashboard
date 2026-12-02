/**
 * Local lookup of campaign/flow creative thumbnails for the Email/Klaviyo
 * Message Performance Log. Images live in `frontend/public/campaign-images/<store>/`
 * (dropped in from the shared "flow images" export) and are indexed by a
 * slugified campaign name in campaignImageManifest.ts.
 *
 * Matching mirrors the normalize -> exact -> substring approach already used
 * server-side in backend/routes/klaviyo/klaviyo.py (find_klaviyo_match), so a
 * miss just falls back to a placeholder icon instead of guessing wrong.
 */
import { campaignImageManifest } from "./campaignImageManifest";

const MANIFEST = campaignImageManifest;

function normalize(name: string): string {
  const cleanName = name.replace(/\s*sub:.*$/i, "").replace(/\s*subject:.*$/i, "").trim();
  return cleanName
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")  // strip accents: "envio" from "envío"
    .replace(/_\d+$/, "")              // trailing Klaviyo id suffix, e.g. "_135496302674"
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

export function getCampaignImage(store: string, campaignName: string | null | undefined): string | null {
  if (!campaignName) return null;
  const key = normalize(campaignName);
  if (!key) return null;

  const storeKey = (store || "").toLowerCase();
  const bucketKeys = Object.keys(MANIFEST);
  const orderedBuckets = [
    ...(MANIFEST[storeKey] ? [MANIFEST[storeKey]] : []),
    ...bucketKeys.filter(k => k !== storeKey).map(k => MANIFEST[k])
  ];

  for (const bucket of orderedBuckets) {
    if (!bucket) continue;
    // Pass 1: exact match
    if (bucket[key]) return bucket[key];

    // Sort slugs by length descending — longer (more specific) slugs first
    const entries = Object.entries(bucket).sort((a, b) => b[0].length - a[0].length);

    // Pass 2: tail match — the key ends with the slug
    for (const [slug, url] of entries) {
      if (key.endsWith(slug) || key.endsWith("-" + slug)) return url;
    }

    // Pass 3: generic substring fallback
    for (const [slug, url] of entries) {
      if (key.includes(slug) || slug.includes(key)) return url;
    }
  }

  return null;
}
