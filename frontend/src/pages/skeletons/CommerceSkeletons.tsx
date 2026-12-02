import PageSkeleton, { type PageSkeletonProps, type SkeletonColumn } from "../../components/ui/PageSkeleton";
import { SkBlock, SkButton, SkCardGrid, SkChart, SkInput, SkKpiTile, SkSplitPanel, SkTable, SkTabs, SkTitle } from "../../components/ui/SkeletonPrimitives";

type Props = Pick<PageSkeletonProps, "name" | "columns" | "rowHeight" | "tab" | "contentOnly">;
// Geometry follows the owning pages; dynamic sheet headings stay blank until known.
const textColumns = (labels: string[]): SkeletonColumn[] => labels.map((label, index) => ({ key: label || `column-${index}`, label, kind: "text" }));
const unknownSheetColumns = textColumns(["", "", "", "", "", "", ""]);

function Actions({ widths = [88, 100, 110] }: { widths?: number[] }) {
  return <div className="flex flex-wrap items-center gap-2">{widths.map((width, index) => <SkButton key={index} width={width} />)}</div>;
}

function SourceCards({ count = 2 }: { count?: number }) {
  return <SkCardGrid count={count} columns={2} cardHeight={250} />;
}

function SourceSheet({ columns }: { columns: SkeletonColumn[] }) {
  return <SkTable checkbox={false} rows={2} rowHeight={62} columns={[{ key: "row", label: "Row", kind: "text", width: 150 }, ...columns]} />;
}

const PRODUCT_SKELETON_COLUMNS: SkeletonColumn[] = [
  { key: "image", label: "", kind: "image", width: 52 },
  { key: "style", label: "Style #", kind: "sku", width: 100 },
  { key: "approval", label: "Approval", kind: "dropdown", width: 92 },
  { key: "vendor", label: "Vendor", kind: "text", width: 118 },
  { key: "retail", label: "Retail", kind: "number", width: 130 },
  { key: "wholesale", label: "Wholesale", kind: "number", width: 130 },
  { key: "wholesaleDiff", label: "Price Diff", kind: "number", width: 130 },
  { key: "customLabel", label: "Google Label", kind: "dropdown", width: 180 },
  { key: "semrushVolume", label: "Volume", kind: "number", width: 90 },
  { key: "semrushPosition", label: "Position", kind: "number", width: 92 },
  { key: "views", label: "Views", kind: "number", width: 90 },
  { key: "sold", label: "Sold", kind: "number", width: 85 },
  { key: "retailSold", label: "Retail Sold", kind: "number", width: 105 },
  { key: "returnNo", label: "Return No", kind: "number", width: 105 },
  { key: "returns", label: "Return", kind: "number", width: 95 },
  { key: "conversionRate", label: "Conversion Rate", kind: "number", width: 135 },
  { key: "stock", label: "Stock", kind: "number", width: 80 },
  { key: "daysOfInventory", label: "Days of Inventory", kind: "number", width: 170 },
  { key: "totalReviews", label: "Total Reviews", kind: "number", width: 120 },
  { key: "avgRating", label: "Avg Rating", kind: "number", width: 105 },
  { key: "tdoChannelStatus", label: "TDO Status", kind: "dropdown", width: 100 },
  { key: "inventoryIssues", label: "Inventory Issues", kind: "text", width: 168 },
  { key: "status", label: "Status", kind: "dropdown", width: 160 },
  { key: "tags", label: "Tags", kind: "dropdown", width: 160 },
  { key: "notes", label: "Notes", kind: "text", width: 190 },
  { key: "createdAt", label: "Created At", kind: "text" },
];

export function ProductsSkeleton({ name = "Products", columns, rowHeight, tab = "all", contentOnly }: Props) {
  const widths: Record<string, number> = tab === "issues" ? { image: 72, style: 140, sold: 110, retailSold: 120, returnNo: 120, stock: 110, inventoryIssues: 180, status: 200 } : tab === "tag" ? { image: 96, style: 220, vendor: 260 } : {};
  const fallbackColumns = PRODUCT_SKELETON_COLUMNS.filter(column => tab === "issues" ? ["image", "style", "sold", "stock", "inventoryIssues", "status"].includes(column.key) : column.key !== "returns");
  const tableColumns = (columns || fallbackColumns).filter(column => column.key !== "bulkEdit").map(column => {
    const definition = PRODUCT_SKELETON_COLUMNS.find(item => item.key === column.key);
    return { ...definition, ...column, kind: definition?.kind || column.kind, width: widths[column.key] || column.width || definition?.width };
  });
  return <PageSkeleton name={name}><div className="space-y-4 p-6">
    {!contentOnly && <><div className="flex flex-wrap items-center justify-between gap-3"><SkTitle width={180} subtitleWidth={320} /><Actions /></div><SkTabs labels={["All", "Sync", "Connection Sheet", "Connection"]} /></>}
    {tab === "connection" ? <SourceCards count={4} /> : tab === "connectionSheet" || tab === "connection_sheet" ? <SourceSheet columns={tableColumns} /> : <>
      {!contentOnly && <div className="flex flex-wrap items-center gap-2"><SkInput width={250} height={36} /><SkInput width={240} height={36} /><Actions widths={tab === "issues" ? [140, 118] : [140, 118, 126, 140, 150]} /></div>}
      <SkTable columns={tableColumns} headerPills rowHeight={rowHeight || (tab === "issues" ? 64 : 52)} checkbox={!columns || columns.some(column => column.key === "bulkEdit")} checkboxWidth={tab === "tag" ? 120 : 76} />
    </>}
  </div></PageSkeleton>;
}

const STYLE_COLUMNS: SkeletonColumn[] = [
  { key: "style", label: "Style & Product", kind: "sku", width: 200 }, { key: "vendor", label: "Vendor Name", kind: "text", width: 170 },
  { key: "store", label: "Store", kind: "dropdown", width: 110 }, { key: "media", label: "Image", kind: "image", width: 212 },
  { key: "created", label: "Created at", kind: "text", width: 130 },
  { key: "actions", label: "", kind: "empty", width: "auto" },
];

export function StyleHubSkeleton({ name = "Pic Bank", tab = "styles", contentOnly }: Props) {
  const viewer = tab.startsWith("viewer_");
  const media = <div className="space-y-3"><SkBlock width="100%" height={tab === "viewer_tags" ? 220 : 380} /><div className="flex gap-2.5 overflow-hidden rounded-xl border border-dark-border p-2.5">{Array.from({ length: 6 }, (_, index) => <SkBlock key={index} width={56} height={56} className="shrink-0" />)}</div></div>;
  return <PageSkeleton name={name}><div className={`space-y-3 ${contentOnly ? "" : "p-4"}`}>
    {!contentOnly && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-border p-3"><SkTitle width={115} subtitleWidth={90} /><SkTabs labels={viewer ? ["Overview", "Images", "Tags"] : ["Styles", "Upload History"]} /><Actions widths={[108, 120, 100]} /></div>}
    {tab === "viewer_images" ? media
      : tab === "viewer_overview" ? <><div className="flex justify-end"><Actions widths={[100, 130]} /></div><div className="grid gap-3 lg:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.8fr)]"><section className="space-y-3 rounded-lg border border-dark-border p-4 lg:row-span-2"><SkTitle width={100} height={12} />{media}</section><section className="space-y-3 rounded-lg border border-dark-border p-4"><SkTitle width={100} height={12} /><SkCardGrid count={4} columns={2} cardHeight={72} /></section><section className="space-y-3 rounded-lg border border-dark-border p-4"><SkTitle width={65} height={12} /><SkBlock width="100%" height={245} /></section><section className="space-y-3 rounded-lg border border-dark-border p-4 lg:col-span-2"><SkTitle width={75} height={12} /><SkBlock width="100%" height={180} /></section></div></>
      : tab === "viewer_tags" ? <><SkSplitPanel sidebarWidth="30%" sidebar={<div className="p-3">{media}</div>}><div className="space-y-4 p-4"><SkTitle width="70%" subtitleWidth="50%" /><SkCardGrid count={6} columns={2} cardHeight={90} /></div></SkSplitPanel><SkCardGrid count={2} columns={2} cardHeight={220} /></>
      : tab === "history" ? <section className="overflow-hidden rounded-2xl border border-dark-border"><div className="border-b border-dark-border p-4"><SkTitle width={150} subtitleWidth={300} /></div><SkTable checkbox={false} columns={textColumns(["When", "Source", "Collection", "Progress", "Status", "Details"])} className="[&_table]:!min-w-[900px]" /></section>
      : <>{!contentOnly && <div className="flex flex-wrap gap-2 rounded-xl border border-dark-border p-2.5"><SkInput width={260} height={40} /><Actions widths={[150, 165, 175, 175]} /></div>}<SkTable checkbox={false} rowHeight={80} columns={STYLE_COLUMNS} className="overflow-hidden rounded-xl border border-dark-border [&_table]:min-w-[1580px] [&_tbody_td:nth-child(4)>span]:!h-14 [&_tbody_td:nth-child(4)>span]:!w-12" /></>}
  </div></PageSkeleton>;
}

const CUSTOMER_COLUMNS: SkeletonColumn[] = [
  { key: "store", label: "Store", kind: "dropdown", width: "6%" }, { key: "customer", label: "Customer", kind: "text", width: "14%" },
  { key: "communicationPreference", label: "Comm Prefrences", kind: "dropdown", width: "14%" }, { key: "topOrder", label: "Top Orders", kind: "text", width: "21%" },
  { key: "spend", label: "Spend (365d)", kind: "text", width: "9%" }, { key: "frequency", label: "Freq", kind: "text", width: "7%" },
  { key: "lastOrder", label: "Last Order", kind: "text", width: "9%" }, { key: "revenueGenerated", label: "Revenue", kind: "text", width: "10%" },
  { key: "registerDate", label: "Register Date", kind: "text", width: "10%" }, { key: "lastReachOut", label: "Reach Out", kind: "text", width: "10%" },
];

const WHOLESALE_OOS_COLUMNS: SkeletonColumn[] = [
  { key: "date", label: "Date sent", kind: "text", width: "11%" }, { key: "store", label: "Store", kind: "dropdown", width: "13%" },
  { key: "order", label: "Order", kind: "sku", width: "16%" }, { key: "items", label: "OOS items", kind: "number", width: "10%" },
  { key: "status", label: "Status", kind: "dropdown", width: "13%" }, { key: "decision", label: "Decision", kind: "dropdown", width: "19%" },
  { key: "owner", label: "Handled by", kind: "dropdown", width: "18%" },
];

export function CustomerMasterSkeleton({ name = "Wholesale List", columns, tab = "dashboard", contentOnly }: Props) {
  const tableColumns = (columns || CUSTOMER_COLUMNS).map(column => ({ ...CUSTOMER_COLUMNS.find(item => item.key === column.key), ...column }));
  const leads = textColumns(["Row", "Store", "First Name", "Last Name", "Email", "Phone", "Country", "Contacted", "language", "Notes"]);
  return <PageSkeleton name={name}><div className={`space-y-3 ${contentOnly ? "" : "p-4"}`}>
    {!contentOnly && <><div className="flex flex-wrap items-center justify-between gap-3"><SkTitle width={160} /><Actions widths={[96, 104, 120]} /></div><SkTabs labels={["Overview", "First Overview", "New Customers Leads", "Wholesale OOS", "Connection Sheet", "Connections"]} /></>}
    {tab === "connections" ? <SourceCards /> : tab === "connection_sheet" ? <SourceSheet columns={tableColumns} /> : tab === "whiteboard" ? <><div className="flex justify-between gap-3"><SkTitle width={160} /><Actions widths={[160, 120]} /></div><div className="min-h-[460px] rounded-lg border border-dark-border p-4"><SkCardGrid count={2} columns={2} cardHeight={220} /></div></> : tab === "wholesale_oos" ? <><div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dark-border p-3"><Actions widths={[72, 65, 75, 65]} /><Actions widths={[32, 110, 90]} /></div><SkTable columns={columns?.length ? columns : WHOLESALE_OOS_COLUMNS} rowHeight={52} /></> : <>
      {!contentOnly && <div className="flex flex-wrap gap-1.5"><SkInput width={224} height={32} /><Actions widths={[128, 128, 128, 128, 128, 128]} /></div>}
      <SkTable checkbox={false} className="[&_table]:min-w-[1240px]" columns={tab === "new_customer_leads" ? (columns?.length ? [{ key: "row", label: "Row", kind: "text", width: 52 }, ...columns] : leads) : tableColumns} />
    </>}
  </div></PageSkeleton>;
}

const PREORDER_COLUMNS = textColumns(["Record ID", "Order #", "Style", "Color", "Size", "SKU / Variant", "Qty", "Customer", "Order Date", "Payment", "Fulfillment", "Shipment", "Tracking", "Ship Date", "Delivery", "Stage", "Issue", "Age", "Owner", "Action", "Factory ETA", "Factory / PO", "Factory Shipment", "Delay Reason", "Source", "System Updated", "Notes"]);

export function PreorderSkeleton({ name = "Preorder Dashboard", columns = PREORDER_COLUMNS, tab = "board", contentOnly }: Props) {
  return <PageSkeleton name={name}><div className={`space-y-3 ${contentOnly ? "" : "p-4"}`}>
    {!contentOnly && <><div className="flex flex-wrap items-center justify-between gap-3"><SkTitle width={220} subtitleWidth={310} /><Actions widths={[96, 112, 90]} /></div><SkTabs labels={["Pre-Order Command Center", "Connections"]} /></>}
    {tab === "connections" ? <SourceCards /> : <>
      {!contentOnly && <><div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">{Array.from({ length: 5 }, (_, index) => <SkKpiTile key={index} height={90} />)}</div><div className="flex flex-wrap gap-2"><SkTabs labels={["By Order", "All Line Items"]} /><SkInput width={250} /><Actions widths={[120, 100]} /></div></>}
      <SkTable checkbox={false} rowHeight={52} headerHeight={54} columns={[{ key: "expand", label: "", kind: "empty", width: 40 }, ...columns]} />
    </>}
  </div></PageSkeleton>;
}

const KLAVIYO_COLUMNS = textColumns(["Attribute", "Message", "Type", "Status", "Sent Date", "Delivered", "Open Rate", "Click Rate", "Unsub", "Revenue", "Bounced", "Spam", "Skipped"]);
const KLAVIYO_SOURCE_COLUMNS: Record<string, SkeletonColumn[]> = {
  cs_klaviyo: textColumns(["Attribute", "Message", "Type", "Status", "Delivered", "Total Open Rate", "Total Click Rate", "Unsub", "Revenue", "Bounced", "Spam", "Skipped"]),
  cs_tdo: textColumns(["Email Campaign Name", "Subject", "Channel", "Status", "Scheduled Date", "Open Rate", "Click Rate", "Conversion Rate", "Revenue", "Orders", "AOV", "Top Styles"]),
  cs_wdo_kos_im: textColumns(["Email Campaign Name", "Type", "Status", "Revenue", "Delivered", "Open Rate", "Click Rate", "Bounced", "Skipped", "Spam", "Unsubscribe", "Sent Date", "Top Styles"]),
};

function KlaviyoDetailLayout({ tab }: { tab: string }) {
  return <div className="space-y-4">
    {tab === "detail_info" ? <>{[7, 5, 8].map((count, index) => <section key={index} className="space-y-3 rounded-lg border border-dark-border p-4"><SkTitle width={[80, 65, 120][index]} height={12} /><div className="grid grid-cols-1 gap-x-10 sm:grid-cols-2">{Array.from({ length: count }, (_, field) => <div key={field} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] items-center gap-6 border-b border-dark-border py-2.5"><SkBlock width="65%" height={8} /><SkBlock width="80%" height={10} /></div>)}</div></section>)}</>
      : tab === "detail_activity" ? <><section className="space-y-3 rounded-lg border border-dark-border p-4"><SkTitle width={150} height={12} /><SkTitle width="75%" subtitleWidth="90%" /></section><SkTitle width={140} height={12} /><SkTable rows={3} rowHeight={74} columns={[{ key: "preview", label: "", kind: "image", width: 48 }, ...textColumns(["Email", "Delivered", "Open", "Click", "Revenue", "Status"])]} className="[&_tbody_td:first-child>span]:!h-[50px] [&_tbody_td:first-child>span]:!w-[34px]" /><SkTitle width={115} height={12} /><SkTable rows={6} columns={textColumns(["Date", "Delivered", "Opened", "Clicked", "Open %", "Revenue"])} /></>
      : <><div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <SkKpiTile key={index} height={110} />)}</div><section className="space-y-3 rounded-lg border border-dark-border p-4"><SkTitle width={205} height={12} /><SkCardGrid count={5} columns={5} cardHeight={68} /></section><SkChart height={208} /></>}
  </div>;
}

export function KlaviyoSkeleton({ name = "Email Marketing & Klaviyo", columns, tab = "dashboard", contentOnly }: Props) {
  const usage = tab === "klaviyo";
  if (tab.startsWith("detail_")) return <PageSkeleton name={name}><div className="space-y-4 p-5">{!contentOnly && <><div className="flex justify-between gap-3"><SkTitle width={240} subtitleWidth={180} /><SkButton width={28} height={28} /></div><SkTabs labels={["Overview", "Info", "Activity"]} /></>}<KlaviyoDetailLayout tab={tab} /></div></PageSkeleton>;
  return <PageSkeleton name={name}><div className="space-y-4 p-4">
    {!contentOnly && <><div className="flex flex-wrap items-center justify-between gap-3"><SkTitle width={235} /><Actions widths={[170, 112, 96]} /></div><SkTabs labels={["Overview", "Klaviyo", "Connection Sheet", "Connections"]} /></>}
    {tab === "connections" ? <SourceCards /> : tab === "connectionSheet" || tab === "connection_sheet" || tab.startsWith("cs_") ? <><SkTabs labels={["Klaviyo", "TDO", "WDO / KOS / IM"]} /><SourceSheet columns={columns || KLAVIYO_SOURCE_COLUMNS[tab] || KLAVIYO_SOURCE_COLUMNS.cs_klaviyo} /></> : usage ? <>
      <div className="flex justify-between gap-3"><SkTitle width={195} subtitleWidth={300} /><Actions widths={[132, 90]} /></div>
      <SkCardGrid count={5} columns={5} cardHeight={115} />
      <SkCardGrid count={6} columns={3} cardHeight={88} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2"><SkKpiTile height={150} /><SkKpiTile height={150} /></div>
      <SkChart height={220} />
    </> : <>
      {!contentOnly && <div className="grid grid-cols-1 gap-4 lg:grid-cols-2"><SkChart height={256} type="bar" /><SkChart height={256} /></div>}
      {!contentOnly && <div className="flex flex-wrap items-center justify-between gap-3"><SkTabs labels={["All", "Klaviyo", "TDO", "WDO", "KOS", "IM"]} /><SkInput width={220} /></div>}
      <SkTable checkbox={false} columns={columns || KLAVIYO_COLUMNS} />
    </>}
  </div></PageSkeleton>;
}

const EXCEPTION_COLUMNS: SkeletonColumn[] = [
  { key: "priority", label: "Priority", kind: "dropdown", width: "6%" }, { key: "order", label: "Order", kind: "sku", width: "11%" },
  { key: "issue", label: "Issue", kind: "text", width: "30%" }, { key: "age", label: "Time pending", kind: "text", width: "8%" },
  { key: "step", label: "Recommended next action", kind: "text", width: "22%" }, { key: "owner", label: "Owner", kind: "dropdown", width: "11%" },
  { key: "status", label: "Status", kind: "dropdown", width: "6%" }, { key: "actions", label: "", kind: "empty", width: "3%" },
];

export function ShipStationExceptionsSkeleton({ name = "ShipStation Exceptions", contentOnly }: Props) {
  return <PageSkeleton name={name}><div className={`space-y-4 ${contentOnly ? "" : "p-5"}`}>
    {!contentOnly && <><div className="flex flex-wrap items-center justify-between gap-3"><SkTitle width={235} subtitleWidth={330} /><Actions widths={[92, 110]} /></div><div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <SkKpiTile key={index} height={92} />)}</div><div className="flex flex-wrap gap-2.5"><SkInput width={320} /><Actions widths={[120, 115, 180, 95]} /></div></>}
    <SkTable checkbox columns={EXCEPTION_COLUMNS} className="[&_col:first-child]:!w-[3%]" />
  </div></PageSkeleton>;
}

export function DropshipCheckerSkeleton({ name = "Dropship Checker", columns, tab = "overview", contentOnly }: Props) {
  const sheetColumns = columns?.length ? columns : unknownSheetColumns;
  return <PageSkeleton name={name}><div className={`space-y-4 ${contentOnly ? "" : "p-5"}`}>
    {!contentOnly && <><div className="flex flex-wrap items-center justify-between gap-3"><SkTitle width={190} subtitleWidth={270} /><Actions widths={[105, 95, 110]} /></div><SkTabs labels={["Overview", "Connection Sheet", "Connection"]} /></>}
    {tab === "connections" ? <SourceCards /> : tab === "connection" ? <SourceSheet columns={sheetColumns} /> : <>
      {!contentOnly && <div className="flex flex-wrap items-center justify-between gap-3"><SkInput width={224} /><Actions widths={[75, 110, 65]} /></div>}
      <SkTable checkbox={false} columns={sheetColumns} />
    </>}
  </div></PageSkeleton>;
}

export function CustomerServiceSkeleton({ name = "Customer Service", columns, tab = "service", contentOnly }: Props) {
  if (tab === "service") return <CustomerServiceInsightsSkeleton name={name} contentOnly={contentOnly} columns={columns} />;
  return <PageSkeleton name={name}><div className="space-y-4 p-5">
    {!contentOnly && <><div className="flex flex-wrap items-center justify-between gap-3"><SkTitle width={190} subtitleWidth={250} /><Actions widths={[180, 95]} /></div><SkTabs labels={["Summary", "Overview", "Missed Calls", "Chargeback Risk", "Connection Sheet", "Connection"]} /></>}
    {tab === "connection" ? <SourceCards count={3} /> : tab === "connection_sheet" ? <SourceSheet columns={columns?.length ? columns : unknownSheetColumns} /> : <>
      {tab !== "ticket_log" && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">{Array.from({ length: 7 }, (_, index) => <SkKpiTile key={index} height={90} />)}</div>}
      {tab !== "ticket_log" && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-border p-4"><SkTitle width={140} subtitleWidth={220} /><SkInput width={230} /><Actions widths={[100, 90]} /></div>}
      <SkTable checkbox={false} columns={columns?.length ? columns : unknownSheetColumns} />
    </>}
  </div></PageSkeleton>;
}

export function CustomerServiceInsightsSkeleton({ name = "Customer Service insights", columns, contentOnly }: Props) {
  return <PageSkeleton name={name}><div className="space-y-5 p-4">
    {!contentOnly && <SkTitle width={190} />}
    <SkTitle width={175} height={12} />
    <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))" }}>{Array.from({ length: 6 }, (_, index) => <SkKpiTile key={index} height={85} />)}</div>
    <SkTitle width={145} height={12} /><SkCardGrid count={3} columns={3} cardHeight={130} />
    <SkTitle width={170} height={12} /><SkTable checkbox={false} rows={7} columns={columns?.length ? columns : textColumns(["Run Timestamp", "Date", "Tag", "Item", "Cause", "Suggested Fix", "Ticket Link", "Status"])} />
  </div></PageSkeleton>;
}

export function DriveSkeleton({ name = "Google Drive", tab = "grid", contentOnly }: Props) {
  if (tab === "editor_properties" || tab === "editor_layers") return <PageSkeleton name={name}><div className="w-full max-w-72 space-y-4 border-l border-dark-border p-4"><SkTabs labels={["Tools", "Layers"]} />{tab === "editor_layers" ? <><SkTitle width={105} height={10} /><div className="space-y-1">{Array.from({ length: 8 }, (_, index) => <div key={index} className="flex items-center gap-1.5 rounded-lg border border-dark-border p-1.5"><SkBlock width={20} height={20} /><SkBlock width={95} height={8} /><SkBlock width={55} height={10} /></div>)}</div></> : <><SkTitle width={55} height={10} /><SkCardGrid count={4} columns={4} cardHeight={48} /><SkTitle width={60} height={10} /><SkCardGrid count={5} columns={5} cardHeight={48} /><SkCardGrid count={6} columns={2} cardHeight={65} /><SkButton width="100%" /></>}</div></PageSkeleton>;
  const files = tab === "list" ? <div className="space-y-2">{Array.from({ length: 10 }, (_, index) => <div key={index} className="flex items-center gap-2 rounded-lg border border-dark-border p-2"><SkBlock width={34} height={34} /><SkTitle width={135} height={9} subtitleWidth={75} /></div>)}</div> : <SkCardGrid count={8} columns={2} cardHeight={145} />;
  return <PageSkeleton name={name}>{contentOnly ? <div className="p-2">{files}</div> : <SkSplitPanel sidebarWidth={320} sidebar={<div className="space-y-4 p-4"><SkTitle width={115} height={14} /><SkTabs labels={["Sheet Images", "Drive Images", "Root Drive"]} /><SkInput width="100%" /><SkTitle width={65} height={10} /><SkCardGrid count={2} columns={2} cardHeight={65} />{files}</div>}><div className="flex min-h-[600px] flex-col gap-4 p-5"><div className="flex justify-between"><SkTitle width={175} /><Actions widths={[70, 80]} /></div><SkBlock width="100%" height={470} /></div></SkSplitPanel>}</PageSkeleton>;
}

const DESIGNER_RESULT_COLUMNS: SkeletonColumn[] = [
  { key: "preview", label: "Preview", kind: "image", width: 90 }, { key: "asset", label: "Asset", kind: "link" },
  { key: "type", label: "Type", kind: "dropdown", width: 110 }, { key: "notes", label: "Notes", kind: "input", width: 200 },
  { key: "date", label: "Date", kind: "input", width: 150 }, { key: "approval", label: "Manager approval", kind: "dropdown", width: 170 },
  { key: "feedback", label: "Manager notes", kind: "input", width: 220 }, { key: "approvedOn", label: "Approval date", kind: "input", width: 150 },
];

function DesignerTemplateLayout() {
  return <div className="grid min-h-[460px] gap-4 xl:grid-cols-[minmax(280px,0.65fr)_minmax(0,1.85fr)]"><aside className="rounded-xl border border-dark-border p-4"><SkTitle width={115} height={14} subtitleWidth={130} /><div className="mt-4 space-y-2">{Array.from({ length: 9 }, (_, index) => <div key={index} className="flex gap-2.5 rounded-lg p-2"><SkBlock width={28} height={28} /><SkTitle width={130} height={10} subtitleWidth={75} /></div>)}</div></aside><section className="space-y-4 rounded-xl border border-dark-border p-4"><div className="flex flex-wrap justify-between gap-3 border-b border-dark-border pb-3"><SkTitle width={165} height={14} subtitleWidth={210} /><SkButton width={145} /></div><div className="space-y-3 rounded-lg border border-dark-border p-3"><SkTitle width={85} height={10} /><SkBlock width="100%" height={260} /></div></section></div>;
}

function DesignerPlanningLayout({ studio }: { studio: boolean }) {
  return <div className={studio ? "grid grid-cols-1 gap-5 lg:grid-cols-2" : "space-y-6"}><section className={`space-y-4 rounded-xl border border-dark-border p-5 ${studio ? "lg:col-span-2" : ""}`}><SkTitle width={65} height={12} /><SkCardGrid count={4} columns={4} cardHeight={studio ? 190 : 230} /></section>{[3, 4].map((count, index) => <section key={index} className="space-y-4 rounded-xl border border-dark-border p-5"><SkTitle width={index ? 115 : 105} height={12} /><SkCardGrid count={count} columns={studio ? 2 : 4} cardHeight={72} /></section>)}<section className={`space-y-4 rounded-xl border border-dark-border p-5 ${studio ? "lg:col-span-2" : ""}`}><SkTitle width={140} height={12} /><SkBlock width="100%" height={145} /><div className="flex justify-end"><SkButton width={115} /></div></section></div>;
}

function DesignerResultLayout({ cards }: { cards: boolean }) {
  return <div className="space-y-4"><div className="flex flex-wrap items-center gap-2 rounded-xl border border-dark-border p-2"><SkButton width={144} /><SkInput width={300} className="min-w-[240px] flex-1" /><SkButton width={65} /></div>{cards ? <div className="space-y-4">{Array.from({ length: 2 }, (_, index) => <article key={index} className="overflow-hidden rounded-xl border border-dark-border"><div className="flex gap-3 border-b border-dark-border p-3"><SkBlock width={56} height={56} /><SkTitle width={175} height={12} subtitleWidth={100} /></div><div className="grid gap-3 p-3 sm:grid-cols-2"><SkBlock width="100%" height={48} className="sm:col-span-2" /><SkCardGrid count={2} columns={2} cardHeight={68} className="sm:col-span-2" /><SkBlock width="100%" height={65} className="sm:col-span-2" /></div></article>)}</div> : <SkTable rows={5} rowHeight={74} columns={DESIGNER_RESULT_COLUMNS} className="[&_tbody_td:first-child>span]:!h-12 [&_tbody_td:first-child>span]:!w-12" />}</div>;
}

export function DesignerSkeleton({ name = "Designer", tab = "images", columns, contentOnly }: Props) {
  if (tab === "images" || tab.startsWith("images_")) return <DriveSkeleton name={name} contentOnly={contentOnly} />;
  if (tab === "editor_properties" || tab === "editor_layers") return <DriveSkeleton name={name} tab={tab} contentOnly={contentOnly} />;
  const optionTwo = tab === "option2" || tab.startsWith("o2_");
  const nested = tab.startsWith("o1_") || tab.startsWith("o2_");
  return <PageSkeleton name={name}><div className="space-y-4 p-5">
    {!contentOnly && <SkTabs labels={nested ? (optionTwo ? ["Overview 1", "Overview 2", "Info", "Planning", "Result", "Info Template"] : ["Overview", "Info", "Planning", "Result", "Info Template"]) : ["Images", "PDP Process", "Option 1", "Option 2", "Connections"]} />}
    {tab === "connections" ? <SourceCards /> : tab.endsWith("info_template") ? <DesignerTemplateLayout /> : tab.endsWith("_planning") ? <DesignerPlanningLayout studio={optionTwo} /> : tab.endsWith("_result") ? <DesignerResultLayout cards={optionTwo} /> : tab === "preview_table" ? <SkTable checkbox={false} rows={6} columns={columns?.length ? columns : unknownSheetColumns} /> : tab === "preview_cards" ? <SkCardGrid count={6} columns={3} cardHeight={160} /> : <>
      <div className="flex justify-between gap-3"><SkTitle width={130} subtitleWidth={220} /><Actions widths={[95, 90]} /></div>
      {tab === "option1" && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{Array.from({ length: 5 }, (_, index) => <SkKpiTile key={index} height={100} />)}</div>}
      {tab.endsWith("_info") ? <SkSplitPanel sidebarWidth={optionTwo ? "60%" : "50%"} sidebar={<SkCardGrid count={4} columns={2} cardHeight={145} />}><div className="space-y-4 p-4"><SkTitle width={160} /><SkBlock width="100%" height={300} /></div></SkSplitPanel> : <div className={`space-y-4 rounded-xl border border-dark-border p-4 ${tab === "option1" ? "min-h-[640px]" : "min-h-[280px]"}`}>{!nested && <SkTabs labels={optionTwo ? ["Overview 1", "Overview 2", "Info", "Planning", "Result", "Info Template"] : ["Inspect workflow"]} />}<SkCardGrid count={2} columns={2} cardHeight={260} /></div>}
    </>}
  </div></PageSkeleton>;
}

export function ProductDetailsSkeleton({ name = "Product details" }: Props) {
  return <PageSkeleton name={name}><div className="space-y-4 p-4"><div className="flex justify-between gap-3"><SkTitle width={135} subtitleWidth={200} /><SkButton width={28} height={28} /></div><SkTabs labels={["TDO", "Wholesale", "Work", "Notes"]} /><SkSplitPanel sidebarWidth={160} sidebar={<SkBlock width={160} height={208} />}><div className="space-y-3 pl-4"><div className="grid grid-cols-2 gap-2"><SkKpiTile height={82} /><SkKpiTile height={82} /></div><SkButton width="100%" height={28} /><SkCardGrid count={4} columns={2} cardHeight={72} /></div></SkSplitPanel><SkTitle width={140} height={12} /><SkTable checkbox={false} rows={5} columns={textColumns(["SKU", "Size", "Price", "Qty", "Sold", "Status"])} /></div></PageSkeleton>;
}

export function KlaviyoExceptionsSkeleton({ name = "Klaviyo exceptions" }: Props) {
  return <PageSkeleton name={name}><div className="space-y-5 p-4"><SkTitle width={165} height={14} /><div className="grid grid-cols-2 gap-3 md:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <SkKpiTile key={index} height={85} />)}</div><SkTable checkbox={false} rows={4} columns={unknownSheetColumns.slice(0, 5)} /><SkTitle width={120} height={14} /><SkCardGrid count={2} columns={2} cardHeight={100} /><SkTitle width={190} height={14} /><SkTable checkbox={false} rows={6} columns={textColumns(["#", "Severity", "Category", "Issue", "Revenue Impact", "Summary", "Action", "Score"])} /></div></PageSkeleton>;
}

export function ShipStationIssuesSkeleton({ name = "ShipStation issues" }: Props) {
  return <PageSkeleton name={name}><div className="space-y-4 p-4"><div className="flex justify-between gap-3"><SkTitle width={140} subtitleWidth={190} /><SkButton width={130} /></div><div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">{Array.from({ length: 8 }, (_, index) => <SkKpiTile key={index} height={85} />)}</div><div className="flex flex-wrap gap-2"><SkInput width={224} /><Actions widths={[100, 110, 130, 130]} /></div><SkTable checkbox={false} columns={[{ key: "expand", label: "", kind: "empty", width: 24 }, ...textColumns(["Priority", "Store", "Order #", "Status", "Issue Type", "Dest", "Pending", "Audit", "Suggested Action"])]} /></div></PageSkeleton>;
}
