export type InvoiceMatrixRow = {
  style: string;
  color: string;
  quantities: Record<string, number>;
  price: string;
};

type MatrixItem = {
  style: string;
  color: string;
  size: string;
  quantity: number;
  price: string;
};

export function normalizeInvoiceSize(size: string): string {
  const normalized = size.trim().toUpperCase();
  const extraLarge = /^(X{2,6})L$/.exec(normalized);
  return extraLarge ? `${extraLarge[1].length}XL` : normalized;
}

/** Keep each price and size when translating order lines into editable matrix rows. */
export function buildInvoiceMatrixRows(items: MatrixItem[]): InvoiceMatrixRow[] {
  const rows = new Map<string, InvoiceMatrixRow>();
  for (const item of items) {
    const size = normalizeInvoiceSize(item.size);
    const key = JSON.stringify([item.style, item.color, item.price]);
    const row = rows.get(key) ?? { style: item.style, color: item.color, quantities: {}, price: item.price };
    row.quantities[size] = (row.quantities[size] ?? 0) + item.quantity;
    rows.set(key, row);
  }
  return [...rows.values()];
}

export function isNonNegativeInvoiceAmount(value: string | number): boolean {
  if (typeof value === "string" && !value.trim()) return false;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0;
}

export function isInvoiceQuantity(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}
