import HealthDashboard from "../components/ops_health/HealthDashboard";

/** Listing › Product Listings Health: the Listings Bot's tracker (Grok Product Listings sheet). */
export default function ProductListingsHealthPage() {
  return <HealthDashboard kind="listings" skeletonKey="product_listings_health" title="Product Listings Health" sheetName="Grok Product Listings sheet" />;
}
