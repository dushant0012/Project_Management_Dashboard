import HealthDashboard from "../components/ops_health/HealthDashboard";

/** Orders › Out of Stock Health: the out-of-stock bot's tracker (Grok Out of Stock sheet). */
export default function OutOfStockHealthPage() {
  return <HealthDashboard kind="oos" skeletonKey="oos_health" title="Out of Stock Health" sheetName="Grok Out of Stock sheet" />;
}
