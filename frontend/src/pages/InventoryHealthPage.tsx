import HealthDashboard from "../components/ops_health/HealthDashboard";
import { PanelAccessButton } from "../components/access/PanelAccessDialog";
import { INVENTORY_HEALTH_ACCESS } from "../components/access/inventoryPanelAccess";

/** Inventory › Inventory Health: the Inventory Bot's tracker (Grok Inventory sheet). */
export default function InventoryHealthPage({ auth }: { auth?: { user?: { role?: string } | null } }) {
  return <HealthDashboard kind="inventory" skeletonKey="inventory_health" title="Inventory Health" sheetName="Grok Inventory sheet"
    headerActions={<PanelAccessButton config={INVENTORY_HEALTH_ACCESS} isAdmin={auth?.user?.role === "admin"} />} />;
}
