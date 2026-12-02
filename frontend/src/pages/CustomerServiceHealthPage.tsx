import HealthDashboard from "../components/ops_health/HealthDashboard";

/** Customers and Support › Customer Service Health: the Freshdesk and Quo bots' tracker (Grok Customer Service sheet). */
export default function CustomerServiceHealthPage() {
  return <HealthDashboard kind="customer-service" skeletonKey="customer_service_health" title="Customer Service Health" sheetName="Grok Customer Service sheet" />;
}
