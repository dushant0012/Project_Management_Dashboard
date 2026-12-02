import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useState, useEffect, useCallback } from "react";
import { api } from "../../lib/api";
import { Search } from "lucide-react";

interface Props {
  auth: { canView: (s: string) => boolean; canEdit: (s: string) => boolean };
}

export default function DeadStockPanel({ auth }: Props) {
  const [selectedStore, setSelectedStore] = useState<string>('All');
  const [vendors, setVendors] = useState<string[]>([]);
  const [selectedVendor, setSelectedVendor] = useState<string>('All');

  // Product table states
  const [productsData, setProductsData] = useState<{ items: any[]; total: number }>({ items: [], total: 0 });
  const [productPage, setProductPage] = useState<number>(1);
  const [productLoading, setProductLoading] = useState<boolean>(false);
  const [productSearch, setProductSearch] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");

  // Fetch unique vendors list
  const loadVendors = useCallback(async () => {
    try {
      const res = await api.getDeadStockVendors(90, selectedStore);
      setVendors(res);
    } catch (e: any) {
      console.error("Failed to load dead stock vendors", e);
    }
  }, [selectedStore]);

  // Fetch dead stock products
  const loadProducts = useCallback(async () => {
    try {
      setProductLoading(true);
      const res = await api.getDeadStockProducts(
        90,
        selectedStore,
        selectedVendor === 'All' ? undefined : selectedVendor,
        debouncedSearch || undefined,
        productPage,
        30
      );
      setProductsData(res);
    } catch (e: any) {
      console.error("Failed to load products", e);
    } finally {
      setProductLoading(false);
    }
  }, [selectedStore, selectedVendor, debouncedSearch, productPage]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  useEffect(() => {
    loadVendors();
  }, [loadVendors]);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(productSearch);
      setProductPage(1);
    }, 300);
    return () => clearTimeout(handler);
  }, [productSearch]);

  useEffect(() => {
    setProductPage(1);
    setSelectedVendor('All');
  }, [selectedStore]);

  useEffect(() => {
    setProductPage(1);
  }, [selectedVendor]);

  return (
    <div className="w-full max-w-full min-w-0 space-y-4">
      {/* Deadstock Product List Table */}
      <div className="card">
        <div className="flex gap-2 mb-4 border-b border-dark-border pb-3">
          {["All", "TDO", "WDO", "KOS", "IM"].map((s) => (
            <button
              key={s}
              onClick={() => setSelectedStore(s)}
              className={`px-4 py-1.5 text-xs font-semibold rounded transition-all ${
                selectedStore === s
                  ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                  : "bg-dark-bg3 text-dark-text3 hover:text-dark-text2 hover:bg-dark-bg2 border border-transparent"
              }`}
            >
              {s}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h4 className="text-sm font-semibold text-dark-text2">Deadstock Product List</h4>
            <p className="text-[10px] text-dark-text3 mt-0.5">
              Detailed catalog of styles with inventory and zero sales in the last 3 months (added between Jan 2023 and Feb 2026).
            </p>
          </div>
          
          <div className="flex items-center gap-3">
            {/* Vendor filter dropdown */}
            <select
              value={selectedVendor}
              onChange={(e) => setSelectedVendor(e.target.value)}
              className="bg-dark-bg border border-dark-border rounded px-2.5 py-1.5 text-xs text-dark-text outline-none focus:border-indigo-500/50 max-w-[180px]"
            >
              <option value="All">All Vendors</option>
              {vendors.map((v, idx) => (
                <option key={idx} value={v}>{v}</option>
              ))}
            </select>

            {/* Search input */}
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-2.5 text-dark-text3" />
              <input
                type="text"
                placeholder="Search SKU/Style or title..."
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                className="input-field text-xs pl-8 pr-3 py-1.5 w-60 bg-dark-bg3/50 border-dark-border"
              />
            </div>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <PageLoadingBoundary compact loading={!!(productLoading)} skeleton={<BodySkeleton name="Dead Stock Panel" kind="table" labels={["Style/SKU","Title","Vendor","Store","Inventory","Age","Created At"]} rows={4} />}>{<ColorableTable id="DeadStockPanel-1"><table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b-2 border-dark-border bg-dark-bg2 text-[10px] text-dark-text3 font-semibold uppercase tracking-wider">
                <th className="py-2.5 px-2">Style/SKU</th>
                <th className="py-2.5 px-2">Title</th>
                <th className="py-2.5 px-2">Vendor</th>
                <th className="py-2.5 px-2 text-center">Store</th>
                <th className="py-2.5 px-2 text-right">Inventory</th>
                <th className="py-2.5 px-2 text-right">Age</th>
                <th className="py-2.5 px-2 text-right">Created At</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-dark-border/50 text-xs">
              {productLoading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center"><></></td>
                </tr>
              ) : productsData.items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-dark-text3 italic text-[11px]">
                    No products match the criteria.
                  </td>
                </tr>
              ) : (
                productsData.items.map((prod: any, idx: number) => (
                  <tr key={idx} className="hover:bg-dark-bg3/50 transition-colors h-10">
                    <td className="py-2 px-2 font-mono font-medium text-indigo-300">{prod.style}</td>
                    <td className="py-2 px-2 max-w-xs truncate text-dark-text2" title={prod.title}>
                      {prod.title}
                    </td>
                    <td className="py-2 px-2 text-dark-text2">{prod.brand_vendor}</td>
                    <td className="py-2 px-2 text-center">
                      <span className="text-[9px] px-1.5 py-0.5 rounded font-bold bg-dark-bg2 border border-dark-border">
                        {prod.store_name}
                      </span>
                    </td>
                    <td className="py-2 px-2 text-right font-semibold text-dark-text2">{prod.inventory}</td>
                    <td className="py-2 px-2 text-right text-dark-text3">{prod.age_days}d</td>
                    <td className="py-2 px-2 text-right text-dark-text3">
                      {prod.created_at ? prod.created_at.split('T')[0] : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table></ColorableTable>}</PageLoadingBoundary>
        </div>

        {/* Pagination */}
        {!productLoading && productsData.total > 0 && (
          <div className="flex items-center justify-between mt-4 pt-3 border-t border-dark-border/40">
            <span className="text-[10px] text-dark-text3">
              Showing {Math.min(productsData.total, (productPage - 1) * 30 + 1)}–{Math.min(productsData.total, productPage * 30)} of {productsData.total.toLocaleString()} products
            </span>
            
            <div className="flex gap-2">
              <button
                disabled={productPage === 1}
                onClick={() => setProductPage(prev => Math.max(1, prev - 1))}
                className="tdo-pager-btn"
              >
                Previous
              </button>
              <span className="px-2 py-1 text-xs text-dark-text2 font-semibold">
                Page {productPage} / {Math.ceil(productsData.total / 30)}
              </span>
              <button
                disabled={productPage >= Math.ceil(productsData.total / 30)}
                onClick={() => setProductPage(prev => prev + 1)}
                className="tdo-pager-btn"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
