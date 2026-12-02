export const COLLECTION_COLUMN_ORDER = [
  "Image",
  "Collection",
  "Collection URL",
  "Store",
  "Vendor",
  "Sales Channels",
  "Products",
  "Tags Condition",
  "Inventory Conditions",
  "Image Alt",
  "GA4 Ranking",
  "GA4 Views",
  "GA4 Synced At",
  "Semrush Ranking",
  "Semrush Views",
  "Semrush Synced At",
] as const;

const orderIndex = new Map<string, number>(COLLECTION_COLUMN_ORDER.map((name, index) => [name.toLocaleLowerCase(), index]));

/** Keep the requested Collection fields in their fixed business order. Any
 * additional or future provider fields follow in their existing order. */
export function orderCollectionColumns<T>(items: T[], nameOf: (item: T) => string = item => String(item)): T[] {
  return items
    .map((item, index) => ({ item, index, rank: orderIndex.get(nameOf(item).trim().toLocaleLowerCase()) ?? COLLECTION_COLUMN_ORDER.length }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(entry => entry.item);
}
