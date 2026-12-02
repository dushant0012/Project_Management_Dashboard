export type DispatchProductSource = {
  orderNumber: string;
  store: string;
  style: string;
  sku: string;
  quantity: number;
  price: number;
  orderDate: string;
  vendor: string;
  imageUrl: string;
};

export type DispatchOrderProduct = {
  name: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  orderDate: string;
  store: string;
  vendor: string;
  imageUrl: string;
};

export const dispatchOrderKey = (orderNumber: string, store: string) => {
  const order = orderNumber.trim().replace(/^#/, "").toLocaleLowerCase();
  return order ? `${store.trim().toLocaleLowerCase()}\u0000${order}` : "";
};

export function buildDispatchOrderProducts(rows: DispatchProductSource[]) {
  const result = new Map<string, Map<string, DispatchOrderProduct>>();
  rows.forEach(row => {
    const orderKey = dispatchOrderKey(row.orderNumber, row.store);
    const sku = row.sku.trim(), name = row.style.trim() || sku;
    if (!orderKey || (!sku && !name)) return;
    const products = result.get(orderKey) || new Map<string, DispatchOrderProduct>();
    const productKey = `${(sku || name).toLocaleLowerCase()}\u0000${row.price}`;
    const current = products.get(productKey);
    const quantity = Number.isFinite(row.quantity) && row.quantity > 0 ? row.quantity : 1;
    products.set(productKey, current
      ? { ...current, quantity: current.quantity + quantity, imageUrl: current.imageUrl || row.imageUrl }
      : { name, sku, quantity, unitPrice: row.price, orderDate: row.orderDate, store: row.store, vendor: row.vendor, imageUrl: row.imageUrl });
    result.set(orderKey, products);
  });
  return new Map([...result].map(([key, products]) => [key, [...products.values()]]));
}
