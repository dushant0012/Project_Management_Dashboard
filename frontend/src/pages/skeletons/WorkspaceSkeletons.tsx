import PageSkeleton, { type PageSkeletonProps, type SkeletonColumn } from "../../components/ui/PageSkeleton";
import { SkBlock, SkButton, SkChart, SkInput, SkKpiTile, SkTable, SkTabs, SkTitle } from "../../components/ui/SkeletonPrimitives";
import { DEFAULT_LAYOUT, PANEL_PREF_KEY } from "../../components/panel/types";

type ColumnSpec = [string, number | string, SkeletonColumn["kind"]?];
const columns = (spec: ColumnSpec[]): SkeletonColumn[] => spec.map(([label, width, kind = "text"], index) => ({ key: String(index), label, width, kind }));

function Actions({ widths = [88, 96] }: { widths?: number[] }) {
  return <div className="flex flex-wrap items-center gap-2">{widths.map((width, index) => <SkButton key={index} width={width} />)}</div>;
}

function MetricRow({ count, className, height = 100 }: { count: number; className: string; height?: number }) {
  return <div className={className}>{Array.from({ length: count }, (_, index) => <SkKpiTile key={index} height={height} />)}</div>;
}

function IdentityCards({ count = 4 }: { count?: number }) {
  return <div className="space-y-2">{Array.from({ length: count }, (_, index) => <div key={index} className="rounded-md border border-dark-border p-3">
    <div className="flex items-start gap-3"><SkBlock width={32} height={32} /><SkTitle width={160} height={13} subtitleWidth={210} /><div className="ml-auto"><SkButton width={80} height={24} /></div></div>
    <div className="mt-3 flex flex-wrap gap-2">{[72, 96, 86, 110, 84].map(width => <SkButton key={width} width={width} height={22} />)}</div>
  </div>)}</div>;
}

// SettingsPage's access cards, directory, integration cards and sync timeline.
export function SettingsSkeleton({ name = "Settings", tab = "access", contentOnly = false }: PageSkeletonProps) {
  return <PageSkeleton name={name}><div className="space-y-3 px-3 pb-4 pt-3 sm:px-4">
    {!contentOnly && <><div className="flex items-center justify-between"><SkTitle width={110} /><SkButton width={170} /></div><SkTabs widths={[180, 160, 190, 185, 170]} /></>}
    {tab === "menu" ? <><div className="flex justify-between gap-3"><Actions widths={[105, 90, 90]} /><SkInput width={250} /></div><div className="space-y-2">{[0, 1, 2, 3, 4].map(index => <SkBlock key={index} height={48} />)}</div></>
      : tab === "recycle" ? <div className="grid gap-3 xl:grid-cols-[260px_minmax(0,1fr)]"><IdentityCards count={5} /><SkTable checkbox={false} columns={columns([["Item", "30%"], ["Deleted by", "20%"], ["Deleted on", "20%"], ["Status", "15%", "dropdown"], ["Actions", "15%"]])} /></div>
      : <><MetricRow count={4} height={96} className="grid grid-cols-2 gap-2 lg:grid-cols-4" /><div className="flex items-center justify-between gap-2"><SkInput width={320} /><Actions widths={tab === "sync" ? [70, 70] : [88, 110, 112]} /></div>
        {tab === "users" ? <SkTable checkbox={false} rowHeight={49} columns={columns([["User", "26%"], ["Role", "12%", "dropdown"], ["Department", "18%", "dropdown"], ["Status", "12%", "dropdown"], ["Created", "14%"], ["Actions", "18%"]])} />
          : tab === "stores" ? <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{[0, 1, 2, 3].map(index => <div key={index} className="space-y-3 rounded-md border border-dark-border p-3"><SkTitle width={160} subtitleWidth={190} /><SkBlock height={45} /><SkButton width="100%" /></div>)}</div>
          : tab === "sync" ? <div className="ml-2 space-y-2 border-l border-dark-border pl-4">{[0, 1, 2, 3, 4].map(index => <div key={index} className="flex justify-between rounded-md border border-dark-border p-3"><SkTitle width={180} height={13} subtitleWidth={120} /><SkButton width={90} /></div>)}</div>
          : <IdentityCards />}</>}
  </div></PageSkeleton>;
}

const adminColumns = columns([["", 64, "image"], ["Style #", 112, "sku"], ["Approval", 120, "dropdown"], ["Vendor", 105], ["Retail", 95], ["Wholesale", 100], ["Price Actions", 195], ["Views", 104, "sku"], ["Sold", 104, "sku"], ["Return", 104, "sku"], ["Conversion Rate", 150, "sku"], ["Stock", 90, "sku"], ["Status", 160, "dropdown"], ["Tags", 180, "dropdown"], ["Notes", 160]]);
export function AdminTemplateSkeleton({ name = "UI Template", tab = "all", contentOnly = false }: PageSkeletonProps) {
  const customerTemplate = tab.startsWith("template-") || tab.startsWith("work-");
  return <PageSkeleton name={name}><div className="max-w-[1400px] space-y-5 p-6">
    {!contentOnly && <><div className="flex justify-between gap-4"><SkTitle width={190} /><div className="space-y-2"><Actions widths={[200, 88]} /><Actions widths={[105, 105, 115, 88]} /></div></div><SkTabs widths={[50, 70, 90, 90, 90, 90, 90, 90, 90, 110]} /></>}
    <div className="flex flex-wrap gap-2"><SkInput width={280} /><Actions widths={[95, 105, 110, 120, 95]} /></div>
    {tab === "connection" ? <div className="grid gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map(index => <div key={index} className="space-y-4 rounded-md border border-dark-border p-4"><SkTitle /><SkBlock height={45} /></div>)}</div>
      : <SkTable checkbox={customerTemplate} columns={customerTemplate ? columns([["Store", 110], ["Customer Name", 200], ["Company", 170], ["Country", 110], ["Spend (365d)", 120, "sku"], ["Freq", 80, "sku"], ["Last Order", 140], ["Action", 90]]) : tab === "gallery" ? columns([["Preview", 48, "image"], ["Name", 240], ["Status", 110, "dropdown"], ["Spend", 110, "sku"], ["Impressions", 110, "sku"], ["Clicks", 110, "sku"], ["Purchases", 110, "sku"], ["ROAS", 110, "sku"], ["Expand", 40]]) : adminColumns} rows={8} />}
    {tab === "all" && <SkChart height={260} />}
  </div></PageSkeleton>;
}

export function AIAssistantSkeleton({ name = "AI Assistant" }: PageSkeletonProps) {
  return <PageSkeleton name={name}><div className="flex h-screen px-6 py-3"><div className="flex min-h-0 w-full overflow-hidden rounded-[24px] border border-dark-border">
    <aside className="hidden w-[250px] shrink-0 space-y-5 border-r border-dark-border p-4 lg:block"><SkButton width="100%" height={42} /><SkTitle width={70} height={12} />{[0, 1, 2, 3, 4].map(index => <SkBlock key={index} height={48} />)}</aside>
    <div className="flex min-w-0 flex-1 flex-col"><div className="flex min-h-[78px] items-center justify-between border-b border-dark-border px-4 py-4 sm:px-6"><SkTitle width={150} subtitleWidth={200} /><SkButton width={32} /></div><div className="min-h-[340px] flex-1" /><div className="space-y-3 border-t border-dark-border p-4 sm:px-6"><SkBlock height={92} /><SkBlock width="42%" height={9} /></div></div>
  </div></div></PageSkeleton>;
}

const taskColumns = columns([["ID", 56, "sku"], ["Task", 220], ["Style", 80, "sku"], ["Manager Inputs", 135], ["Employee Inputs", 220], ["Manager 1 Approval", 140, "dropdown"], ["Manager 2 Approval", 140, "dropdown"], ["Assignee", 150, "dropdown"], ["Subtask", 140], ["Due", 110], ["Status", 130, "dropdown"], ["Priority", 110, "dropdown"], ["Progress", 175], ["Actions", 130], ...["Design Concept", "Internal Approval", "Sent to China", "Sample Shipped", "Sample Received", "Fit Review", "Pattern / Tech Pack", "Photography", "Listing Draft", "Listing Built", "Marketing Live", "Complete"].map((label, index): ColumnSpec => [`P${index + 1}. ${label}`, 150, "dropdown"])]);
export function TaskTrackerSkeleton({ name = "Task Tracker", columns: knownColumns, contentOnly = false, tab }: PageSkeletonProps) {
  let panelWidth = DEFAULT_LAYOUT.open ? DEFAULT_LAYOUT.width : 48;
  try {
    const layout = JSON.parse(localStorage.getItem(`tdo.${PANEL_PREF_KEY}`) || "null");
    if (layout?.v === 1 && typeof layout.open === "boolean") panelWidth = layout.open && Number.isFinite(layout.width) ? layout.width : 48;
  } catch { /* The default matches PanelHost's closed rail. */ }
  return <PageSkeleton name={name}><div className="flex h-full min-w-0"><div className="min-w-0 flex-1 space-y-3 overflow-hidden p-3 md:p-4">
    {!contentOnly && <><div className="flex justify-between gap-3 rounded-2xl border border-dark-border p-3"><SkTitle width={170} subtitleWidth={350} /><Actions widths={[100, 100, 80]} /></div><SkTabs widths={[70, 82, 95, 95, 70, 70]} /><div className="flex justify-between gap-2"><SkInput width={280} /><Actions widths={[95, 100, 80]} /></div></>}
    <SkTable checkbox={false} columns={knownColumns?.length ? knownColumns : taskColumns} rowHeight={44} />
  </div>{!contentOnly && tab !== "workspace" && <aside className="shrink-0 space-y-3 border-l border-dark-border p-2" style={{ width: panelWidth }}>{[0, 1, 2, 3, 4, 5].map(index => <SkBlock key={index} height={32} />)}</aside>}</div></PageSkeleton>;
}

export function TaskManagementSkeleton({ name = "Task Management", contentOnly = false }: PageSkeletonProps) {
  // Same shape as the page: header, list tabs, section tabs, view bar, then groups of rows.
  return <PageSkeleton name={name}><div className="flex h-full flex-col gap-4 px-7 pt-6">
    {!contentOnly && <><div className="flex items-end justify-between gap-3"><SkTitle width={220} height={24} subtitleWidth={420} /><SkButton width={110} /></div><SkTabs widths={[90, 80, 80, 110, 70, 50]} /><Actions widths={[90, 80, 90]} /><div className="flex justify-between gap-3"><Actions widths={[70, 90, 70]} /><SkInput width={280} /></div></>}
    {[0, 1].map(group => <div key={group} className="space-y-2"><SkBlock width={180} height={18} /><SkTable checkbox={false} rows={group ? 3 : 6} rowHeight={40} columns={columns([["Task", "40%"], ["People", "10%"], ["Status", "13%", "dropdown"], ["Priority", "12%", "dropdown"], ["Timeline", "12%"], ["Steps", "10%"]])} /></div>)}
  </div></PageSkeleton>;
}

export function TaskTrackerPanelSkeleton({ name = "Task Tracker" }: PageSkeletonProps) {
  return <PageSkeleton name={name}><div className="flex h-full flex-col"><div className="flex flex-wrap gap-2 border-b border-dark-border p-3"><SkInput width={240} /><Actions widths={[95, 105, 105, 90, 70]} /></div><div className="flex gap-2 border-b border-dark-border px-3 py-1.5"><Actions widths={[95, 62, 70, 90]} /></div><SkTable checkbox={false} headerPills={false} columns={columns([["Task ID", "7%", "sku"], ["Title", "26%"], ["Status", "8%", "dropdown"], ["Priority", "7%", "dropdown"], ["Assignee", "9%"], ["Due", "8%"], ["Department", "8%"], ["Store", "6%"], ["Process", "7%"], ["Data", "6%"], ["Updated", "8%"]])} /></div></PageSkeleton>;
}

export function ConnectionsSkeleton({ name = "Connections" }: PageSkeletonProps) {
  return <PageSkeleton name={name}><div className="max-w-[1400px] space-y-5 p-6"><div className="flex justify-between"><SkTitle width={180} height={24} subtitleWidth={350} /><SkButton width={95} /></div><div className="rounded-xl border border-dark-border p-4"><SkTitle width={160} height={14} subtitleWidth={330} /></div><MetricRow count={3} height={72} className="grid grid-cols-2 gap-3 md:grid-cols-5" /><div className="grid grid-cols-1 gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map(index => <div key={index} className="space-y-4 rounded-md border border-dark-border p-4"><div className="flex gap-2"><SkBlock width={36} height={36} /><SkTitle width={180} height={14} subtitleWidth={130} /><div className="ml-auto"><SkButton width={85} height={25} /></div></div><SkBlock height={36} /><Actions widths={[90, 85, 110]} /><div className="space-y-2 border-t border-dark-border pt-3"><SkBlock height={10} /><SkBlock height={10} /></div></div>)}</div></div></PageSkeleton>;
}

const shippingExceptionColumns = columns(["Priority", "Tracking Number", "Order Number", "Channel", "Order Type", "Ship Date", "Destination / Service Billed", "Service Type (Rated)", "UPS Base Billed ($)", "UPS Adjustment ($)", "UPS Billed Amount ($)", "ShipStation Rated ($)", "Customer Paid Shipping ($)", "Delta: Billed vs Rated ($)", "Delta: Billed vs Paid ($)", "Flags", "Action"].map((label, index): ColumnSpec => [label, index === 6 ? 220 : 150, index >= 8 && index <= 14 ? "sku" : "text"]));
export function ShippingCostControlSkeleton({ name = "Shipping Cost Control", tab = "overview" }: PageSkeletonProps) {
  return <PageSkeleton name={name}><div className="space-y-4 p-4 md:p-6"><div className="flex justify-between"><SkTitle width={220} height={15} subtitleWidth={260} /><Actions widths={[105, 120]} /></div><div className="flex flex-wrap gap-2 border-b border-dark-border pb-4"><SkTabs labels={["Overview", "Invoice Ledger", "Exception Queue", "Carrier Adjustments", "Connection Sheet"]} /><Actions widths={[140, 115, 120]} /></div>
    {tab === "overview" ? <><MetricRow count={4} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" /><div className="grid gap-3 lg:grid-cols-2"><SkChart height={238} type="bar" /><div className="space-y-4 rounded-md border border-dark-border p-4"><SkTitle width={210} height={16} subtitleWidth={150} />{[0, 1, 2, 3, 4].map(index => <SkBlock key={index} height={12} />)}</div></div><div className="rounded-md border border-dark-border p-4"><div className="mb-3 flex justify-between"><SkTitle width={150} height={16} subtitleWidth={270} /><SkButton width={135} /></div><SkTable checkbox={false} rows={5} columns={shippingExceptionColumns} /></div></>
      : tab === "connection" ? <div className="max-w-3xl space-y-4"><SkBlock height={82} /><div className="space-y-4 rounded-md border border-dark-border p-5"><SkTitle width={200} />{[0, 1, 2].map(index => <SkBlock key={index} height={42} />)}</div></div>
      : <SkTable checkbox={false} columns={tab === "ledger" ? columns(["Invoice / date", "Shipments", "Invoice total", "SS quoted", "UPS base", "Adjustments", "UPS final", "Collected", "Variance", "Exceptions", "Status"].map((label, index): ColumnSpec => [label, index === 0 ? 180 : 100, index === 10 ? "dropdown" : index > 0 ? "sku" : "text"])) : shippingExceptionColumns} />}
  </div></PageSkeleton>;
}

export function MissedCallsSkeleton({ name = "Missed Calls", columns: knownColumns, contentOnly = false }: PageSkeletonProps) {
  return <PageSkeleton name={name}><div className={`space-y-5 ${contentOnly ? "" : "p-5"}`}><div className="flex flex-wrap justify-between gap-4"><SkTitle width={130} height={17} subtitleWidth={180} /><Actions widths={[115, 115, 95, 90]} /></div><MetricRow count={5} className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-5" /><div className="grid grid-cols-1 gap-5 xl:grid-cols-2"><SkChart height={356} type="bar" /><SkChart height={356} /></div><div className="overflow-hidden rounded-md border border-dark-border"><div className="flex justify-between border-b border-dark-border px-4 py-3"><SkButton width={100} height={24} /><SkBlock width={120} height={11} /></div><SkTable checkbox={false} columns={knownColumns?.length ? knownColumns : columns([["", 190], ["", 120, "sku"], ["", 120, "sku"], ["", 120, "sku"], ["", 120, "sku"], ["", 120, "sku"]])} /></div></div></PageSkeleton>;
}

export function ChargebackRiskSkeleton({ name = "Chargeback Risk", contentOnly = false }: PageSkeletonProps) {
  return <PageSkeleton name={name}><div className={`flex h-full flex-col gap-3 ${contentOnly ? "" : "p-4 sm:p-5"}`}>
    {!contentOnly && <><SkTitle width={150} height={17} subtitleWidth={300} /><MetricRow count={4} height={92} className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" /></>}
    <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-dark-border"><div className="flex justify-between gap-2 border-b border-dark-border p-3"><SkInput width={250} /><Actions widths={[100, 85]} /></div><SkTable checkbox={false} rowHeight={68} columns={columns([["Priority", "9%", "dropdown"], ["Order", "11%", "sku"], ["The problem", "38%"], ["Next step", "13%"], ["Handled by", "15%", "dropdown"], ["Found", "10%"], ["", "4%"]])} /></div>
  </div></PageSkeleton>;
}
