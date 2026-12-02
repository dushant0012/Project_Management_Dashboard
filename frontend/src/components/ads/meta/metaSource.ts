export type MetaAccount = { id: string; name: string | null; currency: string | null; timezone: string | null; api_version: string };

export function channelName(raw: string): string {
  const words = raw.split("_").filter(Boolean);
  return words.length ? words.map(w => w[0].toUpperCase() + w.slice(1)).join(" ") : "Unknown";
}

export function metaSourceParts(input: { account?: MetaAccount; platforms?: string[]; fetchedAt?: number }): string[] {
  const { account, platforms, fetchedAt } = input;
  const parts = ["Meta Ads"];
  if (account) parts.push(`Account: ${account.name ? `${account.name} (${account.id})` : account.id}`);
  if (account?.currency) parts.push(`Currency: ${account.currency}`);
  if (account?.timezone) parts.push(`Reporting timezone: ${account.timezone}`);
  if (platforms?.length) parts.push(platforms.map(channelName).join(" + "));
  parts.push("Meta-reported purchases & revenue");
  if (fetchedAt) parts.push(`Last fetched ${new Date(fetchedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}`);
  parts.push("Reports may be cached up to 5 min");
  return parts;
}
