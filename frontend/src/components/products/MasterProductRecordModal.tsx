import { lazy, Suspense, useCallback, useMemo, useRef } from "react";
import type { Product } from "../../types";
import type { RowModalTabCustomization } from "../../features/dashboardCustomization";
import { api } from "../../lib/api";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import { useMasterLook } from "../../lib/masterShared";
import { CustomPageRecordModal } from "../custom-pages/CustomPageRecordModal";
import { useOrderSourceTabs } from "../orders/useOrderSourceTabs";
import ProductStyleOverview from "./ProductStyleOverview";
import { ProductTaggingPanel } from "./ProductTaggingPanel";

const ProductsAccessTab = lazy(() => import("../admin/ProductsAccessTab"));
const WorkOrderPanel = lazy(() => import("../workorders/WorkOrderPanel"));
const fallback = <p className="p-6 text-sm text-dark-text3">Loading details…</p>;

export function masterProductRow(product: Product): Record<string, string> {
  const row: Record<string, string> = {
    _row_id: product.style_number, "Style Number": product.style_number,
    Image: product.first_image_url || product.images?.[0]?.src || "",
    Vendor: product.vendor || "", Tags: product.current_target_tags || "",
  };
  for (const store of ["tdo", "wdo", "kos", "im"] as const) {
    row[`${store.toUpperCase()} Product ID`] = String(product[`${store}_product_id`] ?? "");
    row[`${store.toUpperCase()} Admin URL`] = product[`${store}_admin_link`] || "";
  }
  for (let index = 0; index < 5; index++) row[`Google Label ${index}`] = String((product as any)[`google_shopping_label_${index}`] ?? "");
  return row;
}

export default function MasterProductRecordModal({ product, auth, canViewMode, rowPosition, rowCount, onPreviousRow, onNextRow, onClose }: {
  product: Product; auth: any; canViewMode: (mode: any) => boolean;
  rowPosition: number; rowCount: number; onPreviousRow?: () => void; onNextRow?: () => void; onClose: () => void;
}) {
  const row = useMemo(() => masterProductRow(product), [product]);
  const orderTabs = useOrderSourceTabs(null, auth, true, true);
  const canEdit = auth.canEdit("products");
  const [tabs, setTabs] = useUserPreferenceState<RowModalTabCustomization[]>("master-template-1.popup.tabs", []);
  const contentKey = `master-template-1.product.${product.style_number}.content`;
  const content = useRef<Record<string, { value: Record<string, any> }>>({});
  const loadContent = useCallback(async () => {
    const result = await api.getPreference<Record<string, { value: Record<string, any> }>>(contentKey);
    content.current = result.value || {};
    return { items: content.current };
  }, [contentKey]);
  const canOverview = canViewMode("overview");
  // Master Template > Customize: the tabs' layout and the Overview's parts, for everyone.
  const look = useMasterLook();
  const parts = look?.popupParts;
  const canWork = canViewMode("work");
  return <CustomPageRecordModal
    sourceKey="master-template-1-products" templateType="products_dashboard" contextLabel="Master Template 1"
    recordTitle={product.style_number} row={row} headers={Object.keys(row).filter(key => !key.startsWith("_"))}
    rowPosition={rowPosition} rowCount={rowCount} onPreviousRow={onPreviousRow} onNextRow={onNextRow} onClose={onClose}
    productStyle collectionStyle extraTabAccent="indigo" canEdit={canEdit} canConfigure={canEdit}
    tabOrder={["reachouts", "products-access", "connected-analytics", "shopify-tagging", "product-task-steps", "product-task-checklist", "product-task-files", "product-task-activity", ...orderTabs.map(tab => tab.id)]}
    tabLayout={look?.popupTabs}
    readOnlyHeaders={Object.keys(row)} tabs={tabs} onTabsChange={async next => { setTabs(next); }}
    loadContent={loadContent} saveStoredContent={async (tool, value) => {
      const next = { ...content.current, [tool.id]: { value } };
      await api.setPreference(contentKey, next); content.current = next;
    }}
    showReachoutsTab={canWork} reachoutsContent={canWork ? <Suspense fallback={fallback}><WorkOrderPanel itemId={product.style_number} itemType="product" canEdit={canEdit} /></Suspense> : undefined}
    overviewContent={canOverview ? (openTab) => <ProductStyleOverview product={product} metricWindow="30d" canViewWork={canWork}
      visibleSections={{ chart: parts?.chart !== false, variants: parts?.variants !== false, price: canViewMode("price"), publishChannels: canViewMode("publishChannels"), notes: canViewMode("notes") && parts?.notes !== false, tags: canViewMode("tags"), googleLabel: canViewMode("googleLabel"), workSummary: canWork }}
      onOpenMode={mode => {
        if (mode === "work" || mode === "taskTracker") openTab("reachouts");
        else if (mode === "access") openTab("products-access");
        else if (mode === "analytics") openTab("connected-analytics");
        else if (mode === "tags" || mode === "googleLabel") openTab("shopify-tagging");
        else if (mode === "notes") openTab("builtin-notes");
      }} /> : <p className="p-6 text-sm text-dark-text3">Product details are unavailable with your current access.</p>}
    extraTabs={[
      ...(auth.user?.role === "admin" ? [{ id: "products-access", label: "Access", content: <Suspense fallback={fallback}><ProductsAccessTab /></Suspense> }] : []),
      ...(canOverview ? [{ id: "connected-analytics", label: "Analytics", content: <ProductStyleOverview product={product} metricWindow="30d" onOpenMode={() => undefined} visibleSections={{ chart: true, variants: false, workSummary: false, tags: false, googleLabel: false, performance: false, price: false, publishChannels: false, notes: false }} /> }] : []),
      ...(canViewMode("tags") ? [{ id: "shopify-tagging", label: "All Tags", content: <ProductTaggingPanel row={row} /> }] : []),
      ...orderTabs,
    ]}
  />;
}
