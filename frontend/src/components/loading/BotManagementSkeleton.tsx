import PageSkeleton, { type SkeletonColumn } from "../ui/PageSkeleton";
import { SkBlock, SkKpiTile, SkTable } from "../ui/SkeletonPrimitives";

const reportColumns: SkeletonColumn[] = Array.from({ length: 6 }, (_, index) => ({
  key: `report-${index}`, label: "", kind: "text",
}));

export function BotManagementSkeleton({ reportOnly = false }: { reportOnly?: boolean }) {
  return <PageSkeleton name={reportOnly ? "bot report" : "bot activity"} className="!min-h-0 !h-auto">
    <div className="space-y-5 p-5">
      {!reportOnly && <>
        <div className="flex items-center gap-4">
          <SkBlock width={48} height={48} />
          <div className="flex flex-1 flex-col gap-3"><SkBlock width="35%" height={20} /><SkBlock width="50%" height={10} /></div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[0, 1, 2].map(index => <SkKpiTile key={index} height={76} />)}</div>
        <div className="flex gap-3"><SkBlock width={220} height={32} /><SkBlock width={90} height={32} /></div>
      </>}
      <SkTable columns={reportColumns} rows={8} rowHeight={44} />
    </div>
  </PageSkeleton>;
}
