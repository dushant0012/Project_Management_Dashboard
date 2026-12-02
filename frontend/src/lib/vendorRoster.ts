export interface VendorRosterRow {
  sheet_row: number;
  vendor: string;
  active_products: number;
  available_inventory: number;
  last_new_listing_added: string;
  days_since_new_listing: number | null;
  last_listing_updated: string;
  days_since_listing_update: number | null;
  last_large_inventory_movement: string;
  days_since_movement: number | null;
  inventory_change: string;
  notes: string;
}

interface NamedVendor {
  vendor: string;
}

interface ListingVendor extends NamedVendor {
  total_styles: number;
  total_inventory: number;
  last_inventory_updated: string | null;
  days_since_inventory_update: number | null;
  last_listing_date: string | null;
  days_since_listing: number | null;
}

interface SourceVendor extends NamedVendor {
  tdo_listings?: string | number;
}

const vendorKey = (value: string) => value.trim().toLocaleLowerCase();

export function buildVendorRoster(
  sheetRows: VendorRosterRow[],
  listings: Record<string, ListingVendor>,
  sources: Record<string, SourceVendor>,
  gaps: Record<string, NamedVendor>,
  shopifyAuthoritative = false,
): VendorRosterRow[] {
  const sheetByVendor = new Map(sheetRows.map((row) => [vendorKey(row.vendor), row]));
  const names = new Map<string, string>();
  const add = ({ vendor }: NamedVendor) => {
    const name = vendor.trim();
    if (name) names.set(vendorKey(name), names.get(vendorKey(name)) || name);
  };

  sheetRows.forEach(add);
  Object.values(listings).forEach(add);
  Object.values(sources).forEach(add);
  Object.values(gaps).forEach(add);

  return Array.from(names, ([key, vendor]) => {
    const sheetRow = sheetByVendor.get(key);
    const listing = listings[key];
    const source = sources[key];
    if (sheetRow) {
      if (!listing && !shopifyAuthoritative) return sheetRow;
      return {
        ...sheetRow,
        active_products: listing?.total_styles ?? 0,
        available_inventory: listing?.total_inventory ?? 0,
        last_new_listing_added: listing?.last_listing_date || "",
        days_since_new_listing: listing?.days_since_listing ?? null,
        last_listing_updated: listing?.last_listing_date || "",
        days_since_listing_update: listing?.days_since_listing ?? null,
        last_large_inventory_movement: listing?.last_inventory_updated || "",
        days_since_movement: listing?.days_since_inventory_update ?? null,
      };
    }

    return {
      sheet_row: 0,
      vendor,
      active_products: listing?.total_styles ?? (shopifyAuthoritative ? 0 : (Number(source?.tdo_listings) || 0)),
      available_inventory: listing?.total_inventory || 0,
      last_new_listing_added: listing?.last_listing_date || "",
      days_since_new_listing: listing?.days_since_listing ?? null,
      last_listing_updated: listing?.last_listing_date || "",
      days_since_listing_update: listing?.days_since_listing ?? null,
      last_large_inventory_movement: listing?.last_inventory_updated || "",
      days_since_movement: listing?.days_since_inventory_update ?? null,
      inventory_change: "",
      notes: "",
    };
  });
}
