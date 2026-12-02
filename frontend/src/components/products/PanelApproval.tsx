import { resolveReviewDashboard } from "../../lib/reviewDashboard";
import { useLocation } from "react-router-dom";
import { useDashboardMenu } from "../../context/DashboardMenuContext";
import type { PublishedSubtabs } from "../../lib/workspaceSubtabs";
import { ProductTabApproval } from "./ProductTabApproval";

/** The review store's id for the dashboard on this route, or null where reviews don't apply. */
function useReviewDashboard() {
  const { pathname } = useLocation();
  const { dashboards } = useDashboardMenu();
  return resolveReviewDashboard(pathname, dashboards);
}

/** One review per dashboard and active panel, independent of filters and pagination. */
export function PanelApproval({ published }: { published: PublishedSubtabs | null }) {
  const target = useReviewDashboard();
  if (!target) return null;
  const { pathname } = target;
  // Master Template already renders this same control beside its own title.
  if (pathname === "/master-template-1") return null;
  const panel = published?.path === pathname ? published : null;
  const tab = pathname === "/orders/chargeback-risk" ? "chargeback_risk" : panel?.active || "overview";
  const label = panel?.tabs.find(item => item.key === tab)?.label || target.label;
  const endpoint = `/products/panel-approvals/${encodeURIComponent(target.id)}/${encodeURIComponent(tab)}`;
  return <ProductTabApproval key={endpoint} tab={tab} label={label} endpoint={endpoint} />;
}

/**
 * The same manager review for a pop-up: one status per dashboard and kind of pop-up
 * ("Task popup", "Product popup"), not per record, so it reviews the pop-up itself.
 * Stored beside the panel reviews under the key "popup.<kind>".
 */
export function PopupApproval({ kind, label }: { kind: string; label: string }) {
  const target = useReviewDashboard();
  if (!target) return null;
  const tab = `popup.${kind.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 80) || "detail"}`;
  const endpoint = `/products/panel-approvals/${encodeURIComponent(target.id)}/${encodeURIComponent(tab)}`;
  return <ProductTabApproval key={endpoint} tab={tab} label={label} endpoint={endpoint} />;
}
