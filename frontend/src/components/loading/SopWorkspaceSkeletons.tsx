import type { ReactNode } from "react";
import PageSkeleton from "../ui/PageSkeleton";
import { SkBlock, SkKpiTile, SkTable } from "../ui/SkeletonPrimitives";

function SummaryTiles({ tall = false }: { tall?: boolean }) {
  return <div className={`grid min-w-0 grid-cols-2 gap-3 ${tall ? "lg:grid-cols-4" : "xl:grid-cols-4"}`}>
    {Array.from({ length: 4 }, (_, index) => <SkKpiTile key={index} height={tall ? 144 : 112} />)}
  </div>;
}

function TableShape({ labels, rows = 5 }: { labels: string[]; rows?: number }) {
  return <div className="min-w-0 overflow-hidden rounded-md border border-dark-border bg-dark-bg2">
    <SkTable columns={labels.map((label, index) => ({ key: label, label, kind: index === 0 ? "sku" : "text", width: index === 0 ? 200 : 160 }))}
      rows={rows} rowHeight={64} headerPills className="[&_th]:!text-center [&_td]:!text-center [&_.tdo-skeleton-block]:mx-auto" />
  </div>;
}

function SectionShape({ children }: { children: ReactNode }) {
  return <div className="min-w-0 space-y-3"><SkBlock width={156} height={14} />{children}</div>;
}

function WorkspaceShape({ name, frame = false, children }: { name: string; frame?: boolean; children: ReactNode }) {
  return <PageSkeleton name={name} className={frame ? "!min-h-0 min-w-0 flex-1" : "!h-auto !min-h-0 min-w-0"}>
    {frame && <div className="space-y-3 border-b border-dark-border px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3"><SkBlock width={208} height={24} /><div className="flex gap-2"><SkBlock width={112} height={36} /><SkBlock width={80} height={36} /></div></div>
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex gap-1 rounded-md border border-dark-border bg-dark-bg2 p-1"><SkBlock width={116} height={30} /><SkBlock width={104} height={30} /></div><SkBlock width={240} height={36} /></div>
    </div>}
    <div className={`min-w-0 space-y-4 ${frame ? "p-4" : ""}`}>{children}</div>
  </PageSkeleton>;
}

/** Reuse the dashboard's quiet, theme-aware shapes without a second loading clock. */
export function ReturnsWorkspaceSkeleton({ section = "summary" }: { section?: "summary" | "table" }) {
  if (section === "table") return <WorkspaceShape name="return records"><SkBlock width={188} height={12} /><TableShape labels={["Return and order", "Stage", "What to do next", "Due", "Owner", "After fees"]} /></WorkspaceShape>;
  return <WorkspaceShape name="return stages and values">
    <div className="flex flex-wrap items-center gap-4 rounded-md border border-dark-border bg-dark-bg2 px-4 py-3"><SkBlock width={148} height={24} /><SkBlock width={116} height={20} /><SkBlock width={80} height={12} /></div>
    <SummaryTiles tall />
    <div className="flex justify-end"><SkBlock width={132} height={36} /></div>
  </WorkspaceShape>;
}

export function OosWorkspaceSkeleton({ tab = "customers", frame = false }: { tab?: "customers" | "vendors"; frame?: boolean }) {
  return <WorkspaceShape name={tab === "vendors" ? "vendor checks" : "Out of Stock customer work"} frame={frame}>
    {tab === "customers" && <SummaryTiles />}
    <SectionShape><TableShape labels={["Vendor / stock issue rate", "Affected value / repeated items", "Listings investigation", "Last inventory run"]} rows={tab === "vendors" ? 6 : 3} /></SectionShape>
    {tab === "customers" && <SectionShape><TableShape labels={["Order / channel", "Unavailable item", "Stage / next action", "Owner", "Affected value", "Due"]} /></SectionShape>}
  </WorkspaceShape>;
}

export function MarketplaceWorkspaceSkeleton({ tab = "health", frame = false }: { tab?: "health" | "finance"; frame?: boolean }) {
  return <WorkspaceShape name={tab === "finance" ? "marketplace sales and payouts" : "marketplace health"} frame={frame}>
    <SummaryTiles />
    <TableShape labels={tab === "finance" ? ["Marketplace", "Orders", "Net sales", "Contribution", "Cost coverage", "Excluded sales"] : ["Marketplace", "Net sales", "Shipping", "Stock check", "Account health", "Next action"]} rows={4} />
    <SkBlock width={280} height={10} />
    <div className={`grid min-w-0 gap-4 ${tab === "health" ? "xl:grid-cols-[minmax(0,1.7fr)_minmax(270px,1fr)]" : ""}`}>
      <SectionShape><TableShape labels={["Issue / marketplace", "Next action", "Owner", "Work status", "Deadline"]} rows={4} /></SectionShape>
      {tab === "health" && <div className="space-y-4 rounded-md border border-dark-border bg-dark-bg2 p-4"><SkBlock width={160} height={14} />{Array.from({ length: 5 }, (_, index) => <div key={index} className="flex justify-between gap-4 border-b border-dark-border py-3"><SkBlock width="48%" height={10} /><SkBlock width="25%" height={14} /></div>)}</div>}
    </div>
  </WorkspaceShape>;
}

export function WorkspaceRecordSkeleton({ name, layout = "tabbed" }: { name: string; layout?: "tabbed" | "split" }) {
  return <WorkspaceShape name={name}>
    {layout === "tabbed" && <><div className="grid min-w-0 gap-4 rounded-md border border-dark-border bg-dark-bg2 p-4 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: 4 }, (_, index) => <div key={index} className="space-y-3"><SkBlock width="52%" height={9} /><SkBlock width="80%" height={15} /><SkBlock width="65%" height={10} /></div>)}
    </div>
    <div className="flex flex-wrap gap-1 rounded-md border border-dark-border bg-dark-bg2 p-1">{[100, 124, 108, 112, 84, 132].map((width, index) => <SkBlock key={index} width={width} height={32} />)}</div></>}
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      {[0, 1].map(index => <div key={index} className="space-y-4 rounded-md border border-dark-border p-4"><SkBlock width={148} height={12} /><SkBlock width="85%" height={12} /><SkBlock width="65%" height={12} /><SkBlock width="100%" height={80} /></div>)}
    </div>
  </WorkspaceShape>;
}

export function WorkspaceConnectionsSkeleton() {
  return <WorkspaceShape name="workspace source connections">
    <div className="flex items-center gap-3 rounded-md border border-dark-border bg-dark-bg2 p-4"><SkBlock width={36} height={36} /><SkBlock width={200} height={16} /></div>
    <div className="grid min-w-0 gap-3 md:grid-cols-2">{Array.from({ length: 4 }, (_, index) => <div key={index} className="space-y-4 rounded-md border border-dark-border bg-dark-bg2 p-4"><div className="flex items-center gap-3"><SkBlock width={36} height={36} /><SkBlock width="60%" height={14} /></div><SkBlock width="72%" height={10} /><SkBlock width="88%" height={10} /><SkBlock width="56%" height={10} /></div>)}</div>
  </WorkspaceShape>;
}


export function InventoryWorkspaceSkeleton({ summary = false }: { summary?: boolean }) {
  return <WorkspaceShape name={summary ? "inventory summary" : "inventory records"}>
    {summary ? <div className="grid min-w-0 grid-cols-5 gap-2">{Array.from({length:5},(_,i)=><SkKpiTile key={i} height={84} className="min-w-0 overflow-hidden" />)}</div> : <TableShape labels={["Item / SKU", "Brand / Store", "Size / Color", "Stock", "Status / Updated"]} />}
  </WorkspaceShape>;
}
