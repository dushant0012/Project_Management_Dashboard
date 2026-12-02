export function orderNumber(value: unknown): string {
  return String(value ?? "").trim().replace(/^order\s*/i, "").replace(/^#\s*/, "").trim().toLowerCase();
}
export function storeKey(value: unknown): string {
  const key = String(value ?? "").toLowerCase().replace(/https?:\/\//g, "").replace(/\.myshopify\.com\/?$/, "").replace(/[^a-z0-9]/g, "");
  const aliases: Record<string, string> = { thedressoutlet: "tdo", wholesaledressoutlet: "wdo", wholesale: "wdo", discountdresses: "kos", immediateapparel: "ia", im: "ia" };
  return aliases[key] || key;
}
export function orderSourceIdentity(row: Record<string, unknown>) {
  const entries = Object.entries(row);
  const get = (names: string[]) => {
    for (const name of names) {
      const value = entries.find(([key]) => key.toLowerCase().replace(/[^a-z0-9]/g, "") === name)?.[1];
      if (value !== undefined && String(value).trim()) return String(value).trim();
    }
    return "";
  };
  return { order: orderNumber(get(["ordernumber", "orderno", "order", "ordername"])), store: storeKey(get(["store", "channel", "storename", "shop"])) };
}
export function orderSourceMatch(identity: { order: string; store: string }, candidateOrder: unknown, candidateStore?: unknown) {
  if (!identity.order || orderNumber(candidateOrder) !== identity.order) return false;
  const store = storeKey(candidateStore);
  return !identity.store || !store || identity.store === store;
}
export function orderSourceStoreVerified(identity: { store: string }, candidateStore?: unknown) {
  return !identity.store || storeKey(candidateStore) === identity.store;
}
