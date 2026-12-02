import { type ReactNode } from "react";
import PageSkeleton, { type PageSkeletonProps, type SkeletonColumn, type SkeletonCellKind } from "../../components/ui/PageSkeleton";
import { SkBlock, SkButton, SkCardGrid, SkChart, SkInput, SkKpiTile, SkTable, SkTabs, SkTitle } from "../../components/ui/SkeletonPrimitives";

type Props = PageSkeletonProps;
type ColumnSpec = [label: string, width?: number | string, kind?: SkeletonCellKind];
const columnsOf = (specs: ColumnSpec[]): SkeletonColumn[] => specs.map(([label, width = 160, kind = "text"], index) => ({ key: `${index}:${label}`, label, width, kind }));

function Frame({ name, contentOnly, children, className = "" }: Props & { children: ReactNode; }) {
  return <PageSkeleton name={name}>
    <div className={`${contentOnly ? "p-3" : "p-6"} space-y-4 ${className}`}>
      {children}
    </div>
  </PageSkeleton>;
}

function Heading({ contentOnly, tabs, width = 210 }: { contentOnly?: boolean; tabs?: string[]; width?: number; }) {
  if (contentOnly) return null;
  return <>
    <div className="flex flex-wrap items-center justify-between gap-4">
      <SkTitle width={width} subtitleWidth={300} />
      <div className="flex gap-2">
        <SkButton width={140} />
        <SkButton width={88} />
      </div>
    </div>
    {tabs && <SkTabs labels={tabs} className="border-b border-dark-border pb-3" />}
  </>;
}

function Controls({ search = 280, filters = 2 }: { search?: number; filters?: number; }) {
  return <div className="flex flex-wrap items-center gap-2">
    <SkInput width={search} />
    {Array.from({ length: filters }, (_, index) => <SkButton key={index} width={110 + index * 10} />)}
    <SkButton width={80} className="ml-auto" />
  </div>;
}

function Metrics({ count, className, height = 94 }: { count: number; className: string; height?: number; }) {
  return <div className={`grid gap-3 ${className}`}>
    {Array.from({ length: count }, (_, index) => <SkKpiTile key={index} height={height} />)}
  </div>;
}

function SourceMatrix({ columns = [] }: { columns?: SkeletonColumn[]; }) {
  const sourceColumns = columns.length ? columns : columnsOf(Array.from({ length: 6 }, () => ["", 180]));
  return <div className="rounded-xl border border-dark-border">
    <SkTable columns={[{ key: "source", label: "Name", width: 150, kind: "text" }, ...sourceColumns.map(column => ({ ...column, kind: "text" as const }))]} checkbox={false} rows={2} rowHeight={60} />
  </div>;
}

function ConnectionCards({ count = 2 }: { count?: number; }) {
  return <>
    <SkBlock height={68} />
    <SkCardGrid count={count} columns={2} cardHeight={230} />
  </>;
}

function SheetBody({ columns = [], rowHeight = 44 }: Props) {
  // Dynamic sheets do not expose their headers before metadata arrives.
  const pendingColumns = columnsOf([["", 64, "empty"], ["", 240], ["", 180], ["", 150], ["", 220], ["", 160], ["", 180]]);
  return <>
    <Controls />
    <SkTable columns={columns.length ? columns : pendingColumns} rows={12} rowHeight={rowHeight} checkbox={false} />
  </>;
}

const vendorColumns = columnsOf([
  ["Vendor", 210],
  ["Health", 130, "dropdown"],
  ["Active Products", 140],
  ["Total Available Inventory", 180],
  ["Last New Listing Added", 180],
  ["Days Since New Listing", 150],
  ["Last Listing Updated", 170],
  ["Days Since Listing Update", 170],
  ["Last Large Inventory Movement", 210],
  ["Days Since Movement", 150],
  ["Inventory Change", 140],
  ["Notes", 240]
]);
const collectionColumns = columnsOf([
  ["Image", 70, "image"],
  ["Collection", 250],
  ["Products", 95],
  ["Product Conditions", 250],
  ["ID", 112],
  ["Image Alt", 185],
  ["GA4 Ranking", 95],
  ["GA4 Views", 120],
  ["Semrush Ranking", 115],
  ["Semrush Views", 120]
]);
const sopColumns = columnsOf([
  ["Task", 260],
  ["Description", 260],
  ["Owner", 150, "dropdown"],
  ["Spot checker", 150, "dropdown"],
  ["Frequency", 120, "dropdown"],
  ["Length", 90],
  ["Recommended next step", 230],
  ["Today", 130, "dropdown"],
  ["Priority", 110, "dropdown"]
]);
const riskyColumns = columnsOf([
  ["Date Flagged", 140],
  ["Order #", 110, "sku"],
  ["Customer", 180],
  ["Risk Level", 120, "dropdown"],
  ["Why it was flagged", 240],
  ["Warning signs", 230],
  ["What we should review", 240],
  ["Order value", 120],
  ["Review status", 140, "dropdown"],
  ["Reviewer notes", 220],
  ["Resolution date", 150]
]);
// Mirrors ViktorLogsPage's workflow table: icon + category, task link, input
// box, centred status tag, indigo Run button and a two-line output.
const workflowColumns = columnsOf([["Category", 235, "iconText"], ["Task", 270], ["Input Value", 240, "input"], ["Status", 130, "pill"], ["Run", 110, "button"], ["Output / Report", 275], ["What Changed / Result", 240, "link"]]);

export function ViktorLogsSkeleton(props: Props) {
  const tab = props.tab || "workflows";
  const prompts = columnsOf([["Request ID", 150, "sku"], ["Task / Goal", 220], ["Prompt Given", 280], ["Requested By", 150], ["Status", 110, "dropdown"], ["What Got / Result", 220], ["Details", 90, "dropdown"]]);
  const history = columnsOf([["Requested At", 140], ["Task", 200], ["Requested By", 140], ["Status", 100, "dropdown"], ["Result / Link", 200, "link"], ["Notes", 120], ["Details", 80, "dropdown"]]);
  return <Frame {...props}>
    {!props.contentOnly && <div className="flex flex-wrap items-center justify-between gap-4">
      <SkTitle width={150} subtitleWidth={420} />
      <div className="flex items-center gap-2"><SkBlock width={130} height={12} /><SkButton width={118} height={36} /><SkButton width={120} height={36} /><SkButton width={200} height={36} /></div>
    </div>}
    {tab === "chat" ? <div className="flex min-h-[500px] flex-col justify-between gap-8">
      <div className="space-y-4">
        <SkBlock width="58%" height={70} />
        <SkBlock width="72%" height={130} />
      </div>
      <SkInput width="100%" height={70} />
    </div> : <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[0, 1, 2, 3].map(index => <div key={index} className="tdo-skeleton-panel flex-row items-center justify-between" style={{ height: 94 }}>
          <div className="flex flex-col gap-3"><SkBlock width={96} height={10} /><SkBlock width={38} height={20} /></div>
          <SkBlock width={44} height={44} />
        </div>)}
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dark-border p-4">
        <SkInput width={480} height={40} className="min-w-[220px] flex-1" />
        <SkBlock width={190} height={40} className="tdo-skeleton-button" />
        <SkTabs labels={["Workflows", "Run History", "Prompt History"]} className="rounded-xl border border-dark-border p-1" />
        <SkButton width={230} height={40} className="ml-auto" />
      </div>
      <div className="overflow-hidden rounded-2xl border border-dark-border">
        <SkTable
          columns={props.columns?.length ? props.columns : tab === "history" ? history : tab === "prompt_history" || tab === "promptHistory" ? prompts : workflowColumns}
          rows={8}
          rowHeight={tab === "workflows" ? 88 : 58}
          headerHeight={56}
          checkbox={false}
          className="[&_thead]:bg-indigo-500/5 [&_th_span]:!text-indigo-900 dark:[&_th_span]:!text-indigo-300 [&_td:nth-child(4)]:text-center [&_td:nth-child(5)]:text-center" />
      </div>
    </>}
  </Frame>;
}

export function AdsSkeleton(props: Props) {
  const campaign = columnsOf([
    ["Campaign", 250], ["Status", 100, "dropdown"], ["Spend", 110, "number"],
    ["Meta purchase value", 140, "number"], ["Purchases", 100, "number"],
    ["ROAS", 90, "number"], ["CPA", 90, "number"], ["CTR", 90, "number"],
  ]);
  const tab = props.tab || "meta";
  const sourceHeaders = tab === "cs_gallery"
    ? ["Creative Preview", "Post ID", "Ad Name", "Spend", "ROAS", "Clicks", "Impressions", "Engagement"]
    : tab === "cs_live_conversions"
      ? ["Source System", "Source", "Campaign", "Spend", "Purchases", "Orders", "Purchase Value", "ROAS", "CPA"]
      : tab === "cs_order_tracking"
        ? ["Order", "First Visit Page", "Last Visit Page", "Order Value", "No. of Items", "Conversion Window"]
        : ["Campaign", "Type", "Spend", "Purchases", "Purchase Amt", "ROAS", "CPA", "CTR", "CPC", "Impressions", "Budget", "Delivery", "Freq", "Audience"];
  if (tab === "conversions_summary" || tab === "live_conversions" || tab === "live-conversions") return <Frame {...props}>
    <Heading {...props} />
    <Controls filters={1} />
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      {[0, 1, 2].map(index => <div key={index} className="min-h-[300px] rounded-xl border border-dark-border p-4 space-y-4">
        <SkTitle width={110} height={16} />
        <Metrics count={index === 0 ? 6 : 3} className={index === 0 ? "grid-cols-2" : "grid-cols-3"} height={62} />
        <SkTable columns={columnsOf([["Source", "40%"], ["Purchases", "20%", "number"], [index === 0 ? "Orders" : "Value", "20%", "number"], [index === 0 ? "Value" : "%", "20%", "number"]])} rows={3} rowHeight={32} headerPills={false} />
      </div>)}
    </div>
  </Frame>;
  return <Frame {...props}>
    <Heading {...props} tabs={["Ads", "Conversions", "Order Tracking", "Connection Sheet", "Connections"]} />
    {tab === "connection" ? <ConnectionCards count={3} /> : tab.startsWith("cs_") || tab === "connection_sheet" ? <SourceMatrix columns={props.columns?.length ? props.columns : columnsOf(sourceHeaders.map(label => [label, 130]))} /> : tab === "order_tracking" || tab === "conversions" ? <>
      <Controls />
      <SkTable
        checkbox={false}
        columns={columnsOf([["Order", 130], ["First Visit Page", 250, "link"], ["Last Visit Page", 250, "link"], ["Order Value", 120], ["No. of Items", 100], ["Conversion Window", 150]])}
        rows={10} />
    </> : tab === "conversions_table" ? <>
      <Controls filters={1} />
      <SkTable
        checkbox={false}
        columns={columnsOf([["Source System", 150], ["Source", 150], ["Campaign", 230], ["Spend", 110], ["Purchases", 100], ["Orders", 100], ["Purchase Value", 140], ["ROAS", 100], ["CPA", 100]])}
        rows={10} />
    </> : <>
      <div className="overflow-x-auto pb-1"><div className="grid min-w-[960px] grid-cols-10 gap-2">
        {Array.from({ length: 10 }, (_, index) => <SkKpiTile key={index} height={76} className="min-w-0" />)}
      </div></div>
      <Controls filters={3} />
      <SkTable columns={props.columns?.length ? props.columns : campaign} rows={6} rowHeight={66} checkbox={false} />
      <SkChart height={200} />
      <div className="grid gap-4 lg:grid-cols-2">
        <SkChart height={220} type="bar" />
        <SkChart height={220} type="bar" />
      </div>
    </>}
  </Frame>;
}

export function SocialMediaSkeleton(props: Props) {
  if (props.tab === "paid") return <Frame {...props}>
    <Heading {...props} />
    <Controls filters={3} />
    <SkTable checkbox={false} rows={9} rowHeight={70} columns={columnsOf([
      ["Preview", 64, "image"], ["Ad Name", 260], ["Status", 120, "dropdown"], ["Placement / Position", 170], ["Spend", 110, "number"], ["Impressions", 130, "number"], ["Clicks", 90, "number"], ["Purchases", 110, "number"], ["ROAS", 90, "number"], ["Likes", 90, "number"], ["Shares", 90, "number"], ["Views", 100, "number"]
    ])} />
  </Frame>;
  return <Frame {...props}>
    <Heading {...props} tabs={["Facebook", "Instagram", "Media Gallery"]} />
    <Controls filters={3} />
    <SkTable
      checkbox={false}
      rows={9}
      rowHeight={70}
      columns={columnsOf([
        ["Preview", 64, "image"],
        ["Post", 280],
        ["Platform", 120, "dropdown"],
        ["Date", 140],
        ["Status", 120, "dropdown"],
        ["Likes", 95],
        ["Comments", 100],
        ["Shares", 95],
        ["Views", 100],
        ["Leads", 90]
      ])} />
  </Frame>;
}

export function ContentSkeleton(props: Props) {
  const table = columnsOf([
    ["Image", 64, "image"],
    ["Article", 300, "link"],
    ["Date", 96],
    ["Volume", 80],
    ["Position", 80],
    ["Views", 80],
    ["Impr/Clicks", 96],
    ["Time", 80],
    ["Revenue", 96],
    ["Author", 112],
    ["Type", 110, "dropdown"],
    ["Status", 110, "dropdown"]
  ]);
  return <Frame {...props}>
    <Heading {...props} tabs={["Overview", "Connection Sheet", "Connections"]} />
    {props.tab === "connection" ? <ConnectionCards /> : props.tab === "connection_sheet" || props.tab === "connectionSheet" ? <SourceMatrix columns={table} /> : <>
      <div className="rounded-xl border border-dark-border p-4 space-y-3">
        <Controls filters={1} />
        <Metrics count={3} className="grid-cols-1 sm:grid-cols-3" height={64} />
        <SkChart height={260} type="bar" />
      </div>
      <Controls search={208} filters={3} />
      <SkTable columns={props.columns?.length ? props.columns : table} rows={9} rowHeight={58} checkbox={false} />
    </>}
  </Frame>;
}

export function ProductivitySkeleton(props: Props) {
  return <Frame {...props}>
    {!props.contentOnly && <SkTabs labels={["Productivity", "Access"]} />}
    {props.tab?.startsWith("access") ? <>
      <SkTabs labels={["Core", "Merchandising", "Operations", "Tools"]} />
      <SkCardGrid count={6} columns={3} cardHeight={180} />
    </> : props.tab === "sheet_info" || props.tab === "connection" ? <ConnectionCards count={1} /> : <>
      <Metrics count={5} className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-5" height={110} />
      <Controls filters={3} />
      <SkTable
        columns={props.columns?.length ? props.columns : columnsOf([["Employee", 240], ["Total Hours", 144], ...Array.from({ length: 7 }, (): ColumnSpec => ["", 100]), ["Apps & Sites Usage (Week)", 240]])}
        checkbox={false}
        rows={8}
        rowHeight={72}
        headerHeight={58} />
    </>}
  </Frame>;
}

// Mirrors components/seo-console (title, report tabs, pill table).
export function SeoSkeleton(props: Props) {
  // Blank headings: fixed titles here differed from most SEO tabs, so headers visibly changed once data loaded (tester BUG-102).
  const report = columnsOf([["", 360, "link"], ["", 130], ["", 130], ["", 130]]);
  return <Frame {...props}>
    <SkTitle width={190} height={20} />
    <SkTabs labels={["Overview", "Issues", "Pages", "Sitemaps", "Shopping", "Enhancements"]} />
    <SkTable columns={props.columns?.length ? props.columns : report} checkbox={false} rows={10} rowHeight={44} />
  </Frame>;
}

export function CollectionSkeleton(props: Props) {
  if (props.tab === "detail_work") return <WorkOrdersSkeleton {...props} contentOnly tab="kanban" />;
  if (props.tab === "detail_overview") return <Frame {...props}>
    <Metrics count={5} className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-5" height={76} />
    <section className="rounded-xl border border-dark-border p-4 space-y-3">
      <SkTitle width={150} height={15} />
      <div className="rounded-xl border border-dark-border p-4 space-y-3">
        {[82, 68, 73, 57, 90].map((width, index) => <SkBlock key={index} width={`${width}%`} height={14} />)}
      </div>
    </section>
  </Frame>;
  return <Frame {...props}>
    <Heading {...props} tabs={["Overview", "Connection Sheet", "Connection"]} />
    {props.tab === "connections" ? <ConnectionCards /> : props.tab === "connection_sheet" ? <SourceMatrix columns={collectionColumns} /> : props.tab === "detail_analytics" ? <div className="grid gap-4 lg:grid-cols-2">
      {[0, 1, 2, 3].map(i => <SkChart key={i} height={200} />)}
    </div> : props.tab === "detail_notes" ? <div className="grid gap-4 lg:grid-cols-2">
      <SkBlock height={300} />
      <SkBlock height={300} />
    </div> : <>
      {!props.contentOnly && <Controls />}
      <SkTable columns={props.columns?.length ? props.columns : collectionColumns} rows={9} rowHeight={68} checkbox={false} />
    </>}
  </Frame>;
}

export function TemplateSheetSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Overview", "Connection Sheet", "Connections"]} />
    {props.tab === "connection" ? <ConnectionCards count={1} /> : props.tab === "connection_sheet" ? <SourceMatrix columns={props.columns} /> : <SheetBody {...props} />}
  </Frame>;
}
export function AltTagSkeleton(props: Props) { return <TemplateSheetSkeleton {...props} name={props.name || "Alt tag"} />; }
export function CustomSheetSkeleton(props: Props) { return <TemplateSheetSkeleton {...props} name={props.name || "Custom sheet"} />; }

export function ProductErrorsSkeleton(props: Props) {
  const tab = props.tab || "vendor_tracker";
  if (tab.startsWith("listing_health_")) return <Frame {...props}>
    <SkTitle width={250} subtitleWidth={170} />
    <SkTabs labels={["What to fix", "Google status", "Assign"]} />
    {tab === "listing_health_fix" ? <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
      {[0, 1, 2, 3].map(index => <div key={index} className="rounded-xl border border-dark-border p-4 space-y-3"><SkTitle width={170} height={14} /><SkBlock width="90%" height={12} /><SkBlock width="72%" height={12} /><SkButton width={130} /></div>)}
    </div> : tab === "listing_health_gmc" ? <>
      <SkTitle width={230} subtitleWidth={260} />
      <Metrics count={3} className="grid-cols-1 sm:grid-cols-3" height={85} />
      <SkTitle width={140} height={13} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{[0, 1, 2, 3].map(index => <div key={index} className="min-h-[60px] rounded-xl border border-dark-border p-3 space-y-2"><SkBlock width="35%" height={14} /><SkBlock width="70%" height={10} /></div>)}</div>
      <SkTitle width={150} height={13} />
      {[0, 1].map(index => <div key={index} className="rounded-xl border border-dark-border p-3.5 space-y-2"><SkBlock width="35%" height={12} /><SkBlock height={24} /></div>)}
    </> : <>
      <SkTitle width={100} height={13} />
      <div className="flex flex-wrap gap-2">{[90, 110, 95, 105].map((width, index) => <SkButton key={index} width={width} height={30} />)}</div>
      <SkTitle width={130} height={13} />
      <SkTable columns={columnsOf([["Issue Name", "75%"], ["Source", 110]])} rows={4} rowHeight={34} headerPills={false} />
    </>}
  </Frame>;
  if (tab === "incoming" || tab.startsWith("incoming_")) return <Frame {...props}>
    <Heading {...props} />
    <Metrics count={4} className="grid-cols-1 sm:grid-cols-2 xl:grid-cols-4" />
    <Controls filters={3} />
    <SkTable columns={columnsOf([
      ["EDIT", 64, "checkbox"], ["Batch #", 110, "sku"], ["Vendor", 170], ["Destination", 150, "dropdown"], ["Owner", 150, "dropdown"], ["Current Stage", 170, "dropdown"], ["Progress", 110, "number"], ["Items", 90, "number"], ["ETA", 120], ["Status", 130, "dropdown"], ["Priority", 100, "dropdown"]
    ])} rows={9} rowHeight={56} checkbox={false} />
  </Frame>;
  if (tab === "listing_health") return <Frame {...props}>
    <Heading {...props} />
    <Metrics count={4} className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" />
    <Controls filters={2} />
    <SkTable columns={columnsOf([
      ["Product", 280], ["Health", 120, "dropdown"], ["Google", 100, "dropdown"], ["Shopify", 100, "dropdown"], ["Issues", 90, "number"], ["Priority", 100, "dropdown"], ["Assigned", 130, "dropdown"]
    ])} rows={9} rowHeight={66} checkbox={false} />
  </Frame>;
  if (tab === "vendor_tracker") return <VendorTrackerSkeleton {...props} />;
  if (tab === "listing" || tab === "listing_overview" || tab === "listing_connections") return <ListingSkeleton {...props} tab={tab === "listing_connections" ? "connections" : "overview"} />;
  if (tab === "oos_items" || tab === "oos-items") return <WarehouseSkeleton {...props} tab="oos_details" />;
  if (tab.startsWith("oos_")) return <WarehouseSkeleton {...props} tab={tab === "oos_connections" ? "connections" : tab === "oos_overview" ? "overview" : "oos_details"} />;
  if (tab === "missing" || tab.startsWith("missing_")) return <MissingItemsSkeleton {...props} tab={tab === "missing_sources" ? "sources" : "gaps"} />;
  if (tab === "inventory-update") return <InventoryUpdateSkeleton {...props} />;
  return <Frame {...props}>
    <Heading {...props} tabs={["Vendor Tracker", "Incoming", "Missing", "Listing", "Listing Health", "OOS Items"]} />
    <Controls filters={3} />
    <SkTable
      columns={props.columns?.length ? props.columns : columnsOf([
        ["Style", 260, "sku"],
        ["Vendor", 140],
        ["Country", 100],
        ["Size", 80],
        ["Issue Code", 130, "dropdown"],
        ["Description", 230],
        ["Detail", 200],
        ["Serv", 90, "dropdown"],
        ["Dest", 100],
        ["Resolution", 200],
        ["Docs", 140, "link"]
      ])}
      rows={10}
      rowHeight={56}
      checkbox={false} />
  </Frame>;
}

function RankedReturns() {
  return <div className="rounded-xl border border-dark-border p-4 space-y-4">
    <SkTitle width={190} height={16} />
    {[0, 1, 2, 3, 4].map(i => <div key={i} className="flex gap-3 items-center">
      <SkBlock width={28} height={28} />
      <div className="flex-1 space-y-2">
        <SkBlock width={`${80 - i * 8}%`} height={10} />
        <SkBlock width={`${90 - i * 9}%`} height={6} />
      </div>
      <SkBlock width={35} height={14} />
    </div>)}
  </div>;
}

export function ReturnsSkeleton(props: Props) {
  const tab = props.tab || "returns";
  if (tab === "redo_return") return <Frame {...props}>
    <Heading {...props} />
    <Metrics count={4} className="grid-cols-2 md:grid-cols-4" />
    <Controls filters={3} />
    <SkTable columns={props.columns?.length ? props.columns : columnsOf([
      ["Image", 70, "image"], ["Style", 150, "sku"], ["Date", 140], ["Order #", 120, "sku"], ["Product ID", 140], ["Status", 120, "dropdown"], ["Product", 260], ["SKU", 150, "sku"], ["Size", 100], ["Qty", 90, "number"], ["Item Price", 120, "number"], ["Order Total", 130, "number"], ["Reason", 230], ["Type", 130, "dropdown"], ["Discounts", 120, "number"], ["Shipping", 110, "number"], ["Taxes", 100, "number"], ["Customer", 200], ["Email", 240]
    ])} rows={9} rowHeight={62} checkbox={false} />
  </Frame>;
  return <Frame {...props}>
    <Heading {...props} tabs={["Returns", "Redo Return", "Manual Returns", "Return Analysis", "Connection Sheet", "Connections"]} />
    {tab === "connections" ? <ConnectionCards /> : tab.startsWith("connection") ? <SourceMatrix columns={props.columns} /> : tab === "manual_returns" ? <SheetBody {...props} /> : tab === "return_analysis" || tab === "return-analysis" ? <>
      <Metrics count={6} className="grid-cols-1 sm:grid-cols-2 xl:grid-cols-6" />
      <Controls filters={3} />
      <SkTable
        checkbox={false}
        rowHeight={62}
        columns={props.columns?.length ? props.columns : columnsOf([
          ["Image", 64, "image"],
          ["Vendor", 150],
          ["Style", 150, "sku"],
          ["Product", 230],
          ["Shopify Listing", 160, "link"],
          ["GA4 Page Views", 130],
          ["GA4 Purchases", 130],
          ["Product Conversion %", 150],
          ["Refunded Orders", 140],
          ["Refunded Order #s", 190]
        ])} />
    </> : <>
      <Metrics count={6} className="grid-cols-2 md:grid-cols-3 lg:grid-cols-6" />
      <div className="grid gap-5 lg:grid-cols-2">
        <RankedReturns />
        <RankedReturns />
      </div>
      <Controls />
      <SkTable
        checkbox={false}
        columns={columnsOf([["Style", 300, "sku"], ["# Returns", 150], ["Last Return", 180], ["Details", 180, "dropdown"]])}
        rowHeight={52}
        rows={8} />
    </>}
  </Frame>;
}

export function SecuritySkeleton(props: Props) {
  const tab = props.tab || "shopify_logs";
  if (tab === "clone_detection") return <Frame {...props}>
    <Heading {...props} />
    <Controls filters={2} />
    <Metrics count={3} className="grid-cols-2 sm:grid-cols-4" />
    <SkTable columns={columnsOf([
      ["", 24, "empty"], ["Domain", 260, "link"], ["Risk Score", 120, "number"], ["Img", 80, "number"], ["Text", 80, "number"], ["Logo", 80, "number"], ["Dom", 80, "number"], ["Scr", 80, "number"], ["Str", 80, "number"], ["Status", 140, "dropdown"]
    ])} rows={10} rowHeight={48} checkbox={false} />
  </Frame>;
  const log = columnsOf([["Timestamp", 180], ["Action", 130, "dropdown"], ["Image", 64, "image"], ["Store", 100, "dropdown"], ["Product Info", 300], ["Performed By", 180]]);
  const audit = columnsOf([["Timestamp", 180], ["Subject", 150, "dropdown"], ["Event", 280], ["Type", 150, "dropdown"], ["Performed By", 180], ["Link", 140, "link"]]);
  const apps = columnsOf([["App", 260], ["Handle", 220], ["Scopes", 400]]);
  const sourceColumns = tab === "cs_audit_apps" ? apps : tab === "cs_security_audit" || tab === "cs_audit_feed" ? audit
    : tab === "cs_clone_candidates" ? columnsOf(["Domain", "Risk Score", "Img Match", "Text Match", "Logo Match", "Dom. Sim.", "Scr. Sim.", "Str. Sim.", "Status"].map(label => [label, 130]))
      : tab === "cs_clone_detection" || tab === "cs_clone_captcha" ? columnsOf(["Page", "Page URL", "Status", "Provider", "Evidence"].map(label => [label, 130])) : log;
  return <Frame {...props}>
    <Heading {...props} tabs={["Shopify Logs", "Security Audit", "Clone Detection", "Connection Sheet", "Connections"]} />
    {tab === "connections" ? <ConnectionCards /> : tab.startsWith("cs_") || tab === "connection_sheet" ? <SourceMatrix columns={props.columns?.length ? props.columns : sourceColumns} /> : <>
      <Controls search={320} filters={3} />
      <SkTable
        columns={props.columns?.length ? props.columns : tab.includes("apps") ? apps : tab === "security_audit" || tab === "audit_feed" ? audit : log}
        checkbox={false}
        rows={10}
        rowHeight={60} />
    </>}
  </Frame>;
}

export function RiskyOrdersSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Sheet Data", "Connection Sheet", "Connection"]} />
    {props.tab === "connection" ? <ConnectionCards count={1} /> : props.tab === "connection_sheet" ? <SourceMatrix columns={riskyColumns} /> : <>
      <Metrics count={4} className="grid-cols-2 md:grid-cols-4" height={75} />
      <Controls search={340} />
      <SkTable columns={riskyColumns} checkbox={false} rows={10} rowHeight={60} />
    </>}
  </Frame>;
}

export function ReviewsSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Store", "Connection Sheet", "Connections"]} />
    {props.tab === "connection" ? <ConnectionCards /> : props.tab === "connection_sheet" ? <SourceMatrix columns={props.columns} /> : <>
      <Controls search={448} filters={props.tab === "reviews" ? 1 : 0} />
      <SkTitle width={190} height={15} />
      <SkTable
        columns={props.columns?.length ? props.columns : columnsOf([["Store Name", "40%"], ["Avg Rating", "20%"], ["Total Product Reviews", "25%"], ["Details", "15%", "dropdown"]])}
        checkbox={false}
        rows={8}
        rowHeight={65}
        headerHeight={48} />
    </>}
  </Frame>;
}

export function SopSkeleton(props: Props) {
  const tab = props.tab || "overview";
  if (tab.startsWith("detail_")) return <Frame {...props}>
    <SkTitle width={240} subtitleWidth={180} />
    <SkTabs labels={["Overview", "Info", "Workflow", "Activity", "History", "Notes"]} />
    {tab === "detail_overview" ? <>
      <div className="flex justify-end gap-2"><SkButton width={120} /><SkButton width={90} /></div>
      {/* The saved canvas is per user/task; pushedFields starts with no cards. */}
      <div className="min-h-[460px]" />
    </> : tab === "detail_info" ? <div className="space-y-6 rounded-xl border border-dark-border p-5">
      <SkTitle width={140} subtitleWidth={240} />
      <div className="rounded-lg border border-dark-border p-4 space-y-3"><SkBlock width="90%" height={14} /><SkBlock width="72%" height={14} /></div>
      <Metrics count={4} className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" height={68} />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">{[0, 1].map(index => <div key={index} className="rounded-xl border border-dark-border p-4 space-y-4"><SkTitle width={150} height={15} /><SkInput width="100%" /><SkBlock width="65%" height={12} /></div>)}</div>
    </div> : tab === "detail_workflow" ? <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
      {[0, 1, 2, 3].map(index => <div key={index} className="min-h-[320px] rounded-2xl border border-dark-border p-3 space-y-4"><SkTitle width={110} height={16} />{index === 0 && <div className="rounded-xl border border-dark-border p-3 space-y-3"><SkTitle width={130} height={13} /><SkBlock width="75%" height={10} /><SkButton width={90} height={24} /><SkBlock height={6} /></div>}</div>)}
    </div> : tab === "detail_activity" ? <>
      <SkTabs labels={["This Week", "Past Week"]} />
      <SkTable columns={columnsOf([["Task / Responsibility", "26%"], ["Owner", 150, "dropdown"], ["Frequency", 150, "dropdown"], ["Completed Date", 150], ["Priority", 140, "dropdown"]])} rows={4} rowHeight={52} />
      <div className="flex flex-wrap gap-2">{[0, 1, 2, 3].map(index => <SkButton key={index} width={105} />)}</div>
      <SkTable columns={columnsOf([["Task", 176], ...Array.from({ length: 7 }, () => ["", 72, "number"] as ColumnSpec)])} rows={5} rowHeight={36} />
      <SkTitle width={120} height={15} />
      <SkTable columns={columnsOf([["#", 60, "number"], ["Task Name", 240], ["Date", 130], ["Assigned", 150], ["Freq", 125, "dropdown"], ["Priority", 110, "dropdown"], ["Notes", 280]])} rows={3} rowHeight={48} />
    </> : tab === "detail_history" ? <>
      <SkTitle width={160} subtitleWidth={300} />
      <SkTable columns={columnsOf([["Run ID", 110, "sku"], ["Date", 150], ["Completed By", 180], ["Review Status", 150, "dropdown"], ["Notes", 200], ["Reviewer", 160]])} rows={7} rowHeight={48} headerPills={false} />
    </> : <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      {["Manager Notes", "Agent Notes"].map(label => <div key={label} className="min-h-[390px] rounded-2xl border border-dark-border p-4 space-y-4"><SkTabs labels={[label]} /><div className="min-h-[260px] rounded-lg border border-dark-border p-3 space-y-3"><SkBlock width="35%" height={10} /><SkBlock width="90%" height={12} /><SkBlock width="65%" height={12} /></div></div>)}
    </div>}
  </Frame>;
  if (tab.startsWith("dept_") || tab === "all_departments") return <TdoSopSkeleton {...props} />;
  return <Frame {...props}>
    <Heading {...props} tabs={["Overview", "Connection Sheet", "Connections"]} />
    <SkTabs widths={[130, 90, 160, 100, 110, 130]} />
    {tab === "connection" ? <ConnectionCards /> : tab === "connectionSheet" || tab === "connection_sheet" ? <SourceMatrix columns={sopColumns} /> : tab.startsWith("custom") ? <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
      {[0, 1, 2, 3].map(i => <div key={i} className="rounded-2xl border border-dark-border p-3 space-y-3 min-h-[320px]">
        <SkTitle width={110} height={16} />
        <SkBlock height={90} />
        <SkBlock height={90} />
      </div>)}
    </div> : <>
      <Metrics count={4} className="grid-cols-2 sm:grid-cols-4" height={80} />
      <Controls />
      <SkTable columns={props.columns?.length ? props.columns : sopColumns} rows={10} rowHeight={50} checkbox={false} />
    </>}
  </Frame>;
}

export function TdoSopSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Responsibility Tracker", "Employee Ranking", "Manager Review", "Connections"]} />
    <Controls filters={3} />
    {props.tab === "ranking" ? <>
      <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
        <SkChart height={320} type="bar" />
        <SkCardGrid count={3} columns={1} cardHeight={95} />
      </div>
      <SkTable
        columns={columnsOf([["Rank", 80], ["Employee", 220], ["Score", 100], ["Completed", 120], ["Hours", 110], ["Accuracy", 120]])}
        checkbox={false}
        rows={5} />
    </> : <SkTable
      columns={props.columns?.length ? props.columns : columnsOf([
        ["Task", 280],
        ["Final Approval", 150, "dropdown"],
        ["Spot Checker", 150, "dropdown"],
        ["Access Requirements", 200],
        ["Videos", 150, "link"],
        ["Frequency", 120, "dropdown"],
        ["Notes", 230],
        ["Priority", 110, "dropdown"],
        ...Array.from({ length: 7 }, (): ColumnSpec => ["", 72, "empty"]),
        ["Total", 80]
      ])}
      rows={10}
      rowHeight={52}
      checkbox={false} />}
  </Frame>;
}

export function SopTemplateSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Dashboard", "SOP Builder", "Task Master"]} />
    {props.tab === "templates" ? <div className="grid gap-5 xl:grid-cols-[1.15fr_0.85fr]">
      <SkCardGrid count={6} columns={3} cardHeight={180} />
      <div className="space-y-4">
        <SkTitle width={160} />
        <SkBlock height={140} />
        <SkChart height={200} />
      </div>
    </div> : props.tab === "task-master" ? <SheetBody {...props} /> : <>
      <Metrics count={6} className="grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6" />
      <div className="grid gap-5 xl:grid-cols-2">
        {[0, 1, 2, 3].map(i => <SkChart key={i} height={230} type="bar" />)}
      </div>
      <SheetBody {...props} />
    </>}
  </Frame>;
}

export function TaskSheetSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} />
    <Metrics count={5} className="grid-cols-2 md:grid-cols-5" height={86} />
    <Controls search={320} />
    <SkTable
      columns={columnsOf([
        ["Task ID", 80, "sku"],
        ["Assigned To", 144, "dropdown"],
        ["Task Description", 208],
        ["Deadline", 112],
        ["Priority", 96, "dropdown"],
        ["Status", 128, "dropdown"],
        ["Manager Notes", 208],
        ["Employee Notes", 208]
      ])}
      rows={10}
      rowHeight={54}
      checkbox={false} />
  </Frame>;
}

export function WorkOrdersSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Tasks", "Performance"]} />
    {!props.contentOnly && <>
      <Metrics count={4} className="grid-cols-2 sm:grid-cols-4" height={82} />
      <Controls filters={4} />
    </>}
    {props.tab === "kanban" ? <div className="flex gap-4 overflow-hidden min-h-[500px]">
      {[0, 1, 2, 3, 4].map(i => <div key={i} className="w-72 shrink-0 rounded-xl border border-dark-border p-3 space-y-3">
        <SkTitle width={120} height={16} />
        <SkBlock height={120} />
        <SkBlock height={140} />
        <SkBlock height={90} />
      </div>)}
    </div> : <SkTable
      columns={columnsOf([
        ["ID", 90, "sku"],
        ["Title", 280],
        ["Assigned To", 150, "dropdown"],
        ["Priority", 100, "dropdown"],
        ["Progress", 100],
        ["Status", 120, "dropdown"],
        ["Deadline", 120],
        ["Created", 150],
        ["Actions", 140, "dropdown"]
      ])}
      rows={10}
      rowHeight={56}
      checkbox={false} />}
  </Frame>;
}

export function ListingSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Overview", "Connections"]} />
    {props.tab === "connections" ? <ConnectionCards /> : <>
      <Metrics count={5} className="grid-cols-1 md:grid-cols-5" />
      <div className="grid gap-4 xl:grid-cols-[0.75fr_1.25fr]">
        <div className="space-y-3 rounded-xl border border-dark-border p-4">
          <SkTitle width={160} height={16} />
          <SkCardGrid count={6} columns={2} cardHeight={82} />
        </div>
        <div className="rounded-xl border border-dark-border p-4 space-y-3">
          <SkTitle width={130} height={16} />
          <SheetBody columns={props.columns} />
        </div>
      </div>
      <SkTitle width={170} height={16} />
      <SheetBody columns={props.columns} />
    </>}
  </Frame>;
}

export function InventoryUpdateSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Overview", "Connections"]} />
    {props.tab === "connections" ? <ConnectionCards count={1} /> : <div className="rounded-xl border border-dark-border p-4 space-y-4">
      <div className="flex flex-wrap gap-3 items-center">
        <SkTitle width={180} height={16} />
        <SkTabs labels={["Inventory", "New/Update"]} />
        <SkInput width={192} height={32} className="ml-auto" />
        <SkButton width={80} />
      </div>
      {Array.from({ length: 8 }, (_, index) => <div key={index} className="flex gap-4 items-center rounded-xl border border-dark-border px-4 py-3.5">
        <SkBlock width={20} height={20} />
        <SkBlock width={38} height={38} />
        <div className="flex-1 space-y-2">
          <SkBlock width={`${50 + index % 3 * 10}%`} height={12} />
          <SkBlock width="40%" height={8} />
        </div>
        <SkBlock width={90} height={22} />
        <SkBlock width={80} height={10} />
      </div>)}
    </div>}
  </Frame>;
}

export function KosSkuSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Overview", "Connections"]} />
    {props.tab === "connections" ? <ConnectionCards count={1} /> : <>
      <Metrics count={4} className="grid-cols-1 md:grid-cols-2 xl:grid-cols-4" height={155} />
      <div className="grid gap-4 xl:grid-cols-[0.9fr_1.1fr]">
        <SheetBody columns={props.columns} rowHeight={40} />
        <SheetBody columns={props.columns} rowHeight={40} />
      </div>
      <SkTitle width={180} height={16} />
      <SheetBody {...props} />
    </>}
  </Frame>;
}

export function VendorListSkeleton(props: Props) {
  if (props.tab === "inventory-update") return <InventoryUpdateSkeleton {...props} tab="overview" />;
  return <Frame {...props}>
    <Heading {...props} tabs={["Vendor List", "Inventory Update", "Connections"]} />
    {props.tab === "connections" ? <ConnectionCards /> : <>
      <SkTabs labels={["All", "Stale >30d", "Zero Inv"]} />
      <Controls />
      <SkTable
        columns={columnsOf([
          ["Designer", 180],
          ["Current Date", 130],
          ["Last Checked SKU", 150],
          ["Days Ago (SKU)", 120],
          ["Last Checked Inventory 1", 180],
          ["Days Ago (Inv 1)", 140],
          ["Total Inv", 110],
          ["Last Checked Inventory 2", 180],
          ["Days Ago (Inv 2)", 140]
        ])}
        rows={10}
        rowHeight={38}
        checkbox={false} />
    </>}
  </Frame>;
}

export function WarehouseSkeleton(props: Props) {
  const details = props.tab === "oos_details";
  const detailColumns = columnsOf([
    ["Image", 64, "image"],
    ["Order No", 112, "sku"],
    ["SKU", 180, "sku"],
    ["Order", 130],
    ["OOS", 130],
    ["Vendor", 150],
    ["Qty", 82, "number"],
    ["Inventory", 110, "number"],
    ["Confirmed by Manu", 124, "checkbox"],
    ["Recount", 104, "checkbox"],
    ["Note", 220]
  ]);
  return <Frame {...props}>
    <Heading {...props} tabs={["Overview", "All OOS Items", "Connections"]} />
    {props.tab === "connections" ? <ConnectionCards /> : props.tab === "legacy_overview" ? <div className="grid gap-4 lg:grid-cols-2">
      <SkChart height={256} />
      <SkChart height={256} />
    </div> : <>
      {!details && <Metrics count={6} className="grid-cols-2 sm:grid-cols-3 lg:grid-cols-6" />}
      <Controls filters={details ? 4 : 2} />
      <SkTable
        columns={props.columns?.length ? props.columns : details ? detailColumns : columnsOf([["Reported Date", 150], ["Image", 70, "image"], ["Vendor", 180], ["Style", 170, "sku"], ["Status", 150, "dropdown"]])}
        rows={10}
        rowHeight={60}
        checkbox={false} />
    </>}
  </Frame>;
}

export function VendorTrackerSkeleton(props: Props) {
  return <Frame {...props}>
    <Heading {...props} tabs={["Overview", "Connections"]} />
    {props.tab === "connections" ? <ConnectionCards /> : <>
      <Metrics count={3} className="grid-cols-1 md:grid-cols-3" />
      <Controls filters={3} />
      <SkTable columns={props.columns?.length ? props.columns : vendorColumns} checkbox={false} rows={10} rowHeight={48} />
    </>}
  </Frame>;
}

export function WorkOrderDetailSkeleton(props: Props) {
  return <Frame {...props} contentOnly>
    <SkTitle width={300} height={20} />
    <SkTabs widths={[100, 100, 140, 130, 110, 110]} />
    <div className="border-t border-dark-border pt-4 space-y-4">
      <SkTitle width={140} height={14} />
      <SkBlock height={140} />
      <SkTitle width={160} height={14} />
      <Controls filters={1} />
      <SkTable
        checkbox
        columns={columnsOf([["Subtask", 240], ["Assigned", 112, "dropdown"], ["Status", 112, "dropdown"], ["Notes", 150], ["", 92], ["", 92], ["", 116], ["", 116]])}
        rows={4}
        rowHeight={46} />
      <SkCardGrid count={3} columns={3} cardHeight={105} />
    </div>
  </Frame>;
}

export function AdsAuditSkeleton(props: Props) {
  return <Frame {...props} contentOnly>
    <div className="flex gap-5 items-center">
      <SkBlock width={72} height={72} className="!rounded-full" />
      <SkTitle width={230} subtitleWidth={300} />
    </div>
    <Metrics count={7} className="grid-cols-2 sm:grid-cols-4 lg:grid-cols-7" />
    <div className="grid gap-6 lg:grid-cols-2">
      <SkCardGrid count={3} columns={1} cardHeight={55} />
      <SkChart height={220} />
    </div>
    <Controls />
    <SkTable
      checkbox={false}
      columns={columnsOf([
        ["", 8, "empty"],
        ["Campaign Name", 280],
        ["Meta Spend", 100],
        ["Clicks / Sessions", 120],
        ["Meta Purchase Amt", 110],
        ["Meta ROAS", 90],
        ["Click Loss", 90],
        ["Issue Logs", 100, "dropdown"],
        ["", 48, "empty"]
      ])}
      rows={7}
      rowHeight={58} />
  </Frame>;
}

export function MissingItemsSkeleton(props: Props) {
  return <Frame {...props} contentOnly>
    <SkTitle width={260} height={18} />
    <SkTabs labels={["Missing Items", "Sources"]} />
    {props.tab === "sources" ? <SkTable
      columns={columnsOf([["Vendor", 210], ["Non-Sale Listings", 140], ["Source 1", 245, "link"], ["Source 2", 245, "link"], ["Tracked", 120, "dropdown"]])}
      checkbox={false}
      rows={8}
      rowHeight={58} /> : <>
      <Metrics count={5} className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-5" />
      <Controls filters={3} />
      <SkTable
        columns={props.columns?.length ? props.columns : columnsOf([
          ["Style", 150, "sku"],
          ["Vendor", 130],
          ["Competitor", 150],
          ["Status", 120, "dropdown"],
          ["Missing Colors", 180, "dropdown"],
          ["Pricing", 110, "number"],
          ["Sheet Action", 170, "dropdown"],
          ["Detail", 90, "dropdown"]
        ])}
        rows={10}
        rowHeight={56}
        checkbox={false} />
    </>}
  </Frame>;
}

export function ManagementExceptionsSkeleton(props: Props) {
  return <Frame {...props} contentOnly className="!space-y-2">
    <div className="flex items-center justify-between">
      <SkTitle width={180} height={12} />
      <SkButton width={26} height={26} />
    </div>
    <SkTabs widths={[95, 92, 125, 130, 88, 85, 102, 105]} />
  </Frame>;
}

export function SopMonitoringSkeleton(props: Props) {
  return <Frame {...props} contentOnly>
    <Metrics count={4} className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" />
    <Controls filters={3} />
    <SkTable
      columns={columnsOf([["Run ID", 110, "sku"], ["SOP Name", 240], ["Version", 100], ["Department", 170], ["Started By", 170], ["Started At", 160], ["Due Date", 160], ["Status", 130, "dropdown"]])}
      checkbox={false}
      rows={8}
      rowHeight={46} />
  </Frame>;
}

export function PerformanceSkeleton(props: Props) {
  return <Frame {...props} contentOnly>
    <SkChart height={280} type="bar" />
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: 6 }, (_, index) => <div key={index} className="rounded-xl border border-dark-border p-4 space-y-4">
        <div className="flex justify-between">
          <SkTitle width={140} height={15} subtitleWidth={90} />
          <SkBlock width={48} height={34} />
        </div>
        <SkBlock height={6} />
        <div className="grid grid-cols-4 gap-2">
          {[0, 1, 2, 3].map(i => <SkTitle key={i} width={50} height={8} subtitleWidth={30} />)}
        </div>
        <div className="flex gap-2">
          <SkButton width="75%" />
          <SkButton width={40} />
        </div>
      </div>)}
    </div>
  </Frame>;
}
