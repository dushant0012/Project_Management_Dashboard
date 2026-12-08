import { type ComponentType } from "react";
import { CONNECTION_SHEETS_ENABLED, isConnectionSheetTab } from "../../lib/connectionSheets";
import PageSkeleton, { type PageSkeletonProps, type SkeletonColumn } from "./PageSkeleton";
import { SkBlock, SkButton, SkTable, SkTitle } from "./SkeletonPrimitives";
import {
  AIAssistantSkeleton, AdminTemplateSkeleton, ChargebackRiskSkeleton,
  ConnectionsSkeleton, MissedCallsSkeleton, SettingsSkeleton,
  ShippingCostControlSkeleton, TaskManagementSkeleton, TaskTrackerSkeleton, TaskTrackerPanelSkeleton,
} from "../../pages/skeletons/WorkspaceSkeletons";
import {
  CustomerMasterSkeleton, CustomerServiceInsightsSkeleton, CustomerServiceSkeleton,
  DesignerSkeleton, DriveSkeleton, DropshipCheckerSkeleton,
  PreorderSkeleton, ProductDetailsSkeleton, ProductsSkeleton,
  ShipStationExceptionsSkeleton, ShipStationIssuesSkeleton, StyleHubSkeleton,
} from "../../pages/skeletons/CommerceSkeletons";
import {
  AdsAuditSkeleton, AltTagSkeleton, CollectionSkeleton, ContentSkeleton,
  CustomSheetSkeleton, InventoryUpdateSkeleton,
  ListingSkeleton, ManagementExceptionsSkeleton, MissingItemsSkeleton, PerformanceSkeleton,
  ProductErrorsSkeleton, ProductivitySkeleton, ReturnsSkeleton,
  RiskyOrdersSkeleton, SocialMediaSkeleton,
  SopMonitoringSkeleton, SopSkeleton, SopTemplateSkeleton,
  TdoSopSkeleton, VendorTrackerSkeleton,
  ViktorLogsSkeleton, WarehouseSkeleton, WorkOrderDetailSkeleton, WorkOrdersSkeleton,
} from "../../pages/skeletons/OperationsSkeletons";
import HealthSkeleton from "../ops_health/HealthSkeleton";
// SEO and Ads now show the new pages (AI audit template), so they wait on the new pages' skeleton.
import { PageSkeleton as V2PageSkeleton } from "../../v2/ui/Skeleton";

type SkeletonComponent = ComponentType<PageSkeletonProps>;

const shellColumns: SkeletonColumn[] = [
  ["Style", 140, "sku"],
  ["Name", "32%"],
  ["Status", 140, "dropdown"],
  ["Updated", 160],
  ["Owner", "20%"],
].map(([label, width, kind = "text"], index) => ({ key: String(index), label: String(label), width: width as number | string, kind: kind as SkeletonColumn["kind"] }));

/** Unknown routes and the pre-shell workspace wait used to render an empty
 *  colored box. On the light theme that box is the page background, so a slow
 *  production load looked like a blank white screen. */
function UnavailableSkeleton({ name = "workspace" }: PageSkeletonProps) {
  return <PageSkeleton name={name}><div className="flex h-full min-h-[340px] bg-dark-bg">
    <aside className="hidden w-56 shrink-0 flex-col gap-2 border-r border-dark-border bg-dark-bg2 p-3 sm:flex">
      <SkBlock width={108} height={18} />
      {Array.from({ length: 8 }, (_, index) => <SkBlock key={index} height={32} />)}
    </aside>
    <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <SkTitle width={168} subtitleWidth={220} />
        <SkButton width={96} />
      </div>
      <SkTable checkbox={false} rows={10} columns={shellColumns} />
    </div>
  </div></PageSkeleton>;
}

// Pure layout modules are eager so the route fallback never suspends itself.
export const dashboardSkeletons: Record<string, SkeletonComponent> = {
  settings: SettingsSkeleton,
  ui_template: AdminTemplateSkeleton,
  ai_assistant: AIAssistantSkeleton,
  task_tracker: TaskTrackerSkeleton,
  task_management: TaskManagementSkeleton,
  task_template: TaskManagementSkeleton,
  connections: ConnectionsSkeleton,
  shipping_cost_control: ShippingCostControlSkeleton,
  missed_calls: MissedCallsSkeleton,
  chargeback_risk: ChargebackRiskSkeleton,
  viktor_logs: ViktorLogsSkeleton,
  dropship_checker: DropshipCheckerSkeleton,
  stylehub: StyleHubSkeleton,
  ads: V2PageSkeleton,
  social_media: SocialMediaSkeleton,
  drive: DriveSkeleton,
  designer: DesignerSkeleton,
  content: ContentSkeleton,
  klaviyo: V2PageSkeleton,
  productivity: ProductivitySkeleton,
  seo: V2PageSkeleton,
  collection: CollectionSkeleton,
  alt_tag: AltTagSkeleton,
  product_errors: ProductErrorsSkeleton,
  products: ProductsSkeleton,
  returns: ReturnsSkeleton,
  customer_service: CustomerServiceSkeleton,
  shipstation_exceptions: ShipStationExceptionsSkeleton,
  preorder_dashboard: PreorderSkeleton,
  risky_orders: RiskyOrdersSkeleton,
  customer_master: CustomerMasterSkeleton,
  sop: SopSkeleton,
  tdo_sop: TdoSopSkeleton,
  sop_template: SopTemplateSkeleton,
  work_orders: WorkOrdersSkeleton,
  listing: ListingSkeleton,
  inventory_update: InventoryUpdateSkeleton,
  inventory_health: HealthSkeleton,
  customer_service_health: HealthSkeleton,
  product_listings_health: HealthSkeleton,
  returns_health: HealthSkeleton,
  oos_health: HealthSkeleton,
  order_shipping_health: HealthSkeleton,
  image_health: HealthSkeleton,
  warehouse: WarehouseSkeleton,
  vendor_tracker: VendorTrackerSkeleton,
  return_analysis: props => <ReturnsSkeleton {...props} tab="return_analysis" />,
  custom_sheet: CustomSheetSkeleton,
  "designer:editor_properties": DriveSkeleton,
  "designer:editor_layers": DriveSkeleton,
  "products:details": ProductDetailsSkeleton,
  "task_tracker:tasks": TaskTrackerPanelSkeleton,
  "task_tracker:management_exceptions": ManagementExceptionsSkeleton,
  "customer_service:service": CustomerServiceInsightsSkeleton,
  "customer_service:missed_calls": MissedCallsSkeleton,
  "customer_service:chargeback_risk": ChargebackRiskSkeleton,
  "shipstation_exceptions:issues": ShipStationIssuesSkeleton,
  "work_orders:detail": WorkOrderDetailSkeleton,
  "work_orders:performance": PerformanceSkeleton,
  "ads:audit": AdsAuditSkeleton,
  "product_errors:missing": MissingItemsSkeleton,
  "sop:monitoring": SopMonitoringSkeleton,
};

const aliases: Record<string, string> = {
  "UI Template": "ui_template",
  "AI Assistant": "ai_assistant",
  "Task Tracker": "task_tracker",
  "Task Management": "task_management",
  "Shipping Cost Control": "shipping_cost_control",
  "Missed Calls": "missed_calls",
  "Chargeback Risk": "chargeback_risk",
  "Products": "products",
  "product details": "products:details",
  "Product details": "products:details",
  "Wholesale List": "customer_master",
  "W List": "customer_master",
  "Preorder Dashboard": "preorder_dashboard",
  "Email / Klaviyo": "klaviyo",
  "Klaviyo exceptions": "klaviyo:exceptions",
  "ShipStation": "shipstation_exceptions",
  "ShipStation Exceptions": "shipstation_exceptions",
  "ShipStation issues": "shipstation_exceptions:issues",
  "Dropship Checker": "dropship_checker",
  "Customer Service overview": "customer_service:overview",
  "Customer Service insights": "customer_service:service",
  "Designer images": "designer:images",
  "Drive files": "drive",
  "Designer prompt system": "designer:preview_table",
  "Viktor Operations Console": "viktor_logs",
  "Workfolio": "productivity",
  "Collections": "collection",
  "Listing Manager": "listing",
  "Listing Maintenance": "product_errors",
  "SOP sheet": "sop",
  "SOP tracker": "tdo_sop",
  "SOP monitoring": "sop:monitoring",
  "Employee Productivity": "tdo_sop",
  "SOP Templates": "sop_template",
  "Custom sheet": "custom_sheet",
  "Custom Sheets": "custom_sheet",
  "work order": "work_orders:detail",
  "Ads Audit": "ads:audit",
  "Missing Items": "product_errors:missing",
  "management exceptions": "task_tracker:management_exceptions",
  "Performance Dashboard": "work_orders:performance",
  product_details: "products:details",
  work_order_detail: "work_orders:detail",
  ads_audit: "ads:audit",
  missing_items: "product_errors:missing",
  management_exceptions: "task_tracker:management_exceptions",
  sop_monitoring: "sop:monitoring",
  performance: "work_orders:performance",
  customer_service_insights: "customer_service:service",
  klaviyo_exceptions: "klaviyo:exceptions",
  shipstation_issues: "shipstation_exceptions:issues",
};

export function resolveDashboardSkeleton(key: string | undefined, name?: string) {
  const requested = aliases[key || ""] || key || aliases[name || ""] || name?.toLowerCase().replace(/[\s/]+/g, "_") || "workspace";
  const [dashboard, ...tabParts] = requested.split(":");
  if (!CONNECTION_SHEETS_ENABLED && isConnectionSheetTab(dashboard, tabParts.join(":"))) {
    return { component: dashboardSkeletons[dashboard], key: dashboard, tab: undefined };
  }
  const component = dashboardSkeletons[requested] || dashboardSkeletons[dashboard];
  return { component, key: requested, tab: tabParts.join(":") || undefined };
}

export function DashboardSkeleton({ skeletonKey, name, tab, ...props }: PageSkeletonProps) {
  const base = resolveDashboardSkeleton(skeletonKey, name);
  const activeTab = tab && !CONNECTION_SHEETS_ENABLED && isConnectionSheetTab(base.key.split(":")[0], tab) ? undefined : tab;
  const resolved = activeTab && !base.key.includes(":") ? resolveDashboardSkeleton(`${base.key}:${activeTab}`, name) : base;
  const Component = resolved.component;
  if (!Component) return <UnavailableSkeleton name={name} />;
  return <Component {...props} name={name} tab={activeTab || resolved.tab} />;
}
