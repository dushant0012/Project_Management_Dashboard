import PageSkeleton from "../ui/PageSkeleton";
import { SkBlock, SkChart, SkTable } from "../ui/SkeletonPrimitives";

type BodySkeletonProps = {
  name: string;
  kind: "table" | "list" | "fields" | "media" | "chart" | "paragraph";
  labels?: string[];
  rows?: number;
  columns?: number;
  height?: number;
  avatar?: boolean;
};

/** Body shapes are supplied by each caller to match the content being loaded. */
export default function BodySkeleton({ name, kind, labels = [], rows = 4, columns = 2, height = 160, avatar = false }: BodySkeletonProps) {
  return (
    <PageSkeleton name={name} variant="detail" className="!min-h-0 w-full">
      {kind === "table" ? (
        <SkTable
          columns={labels.map((label, index) => ({ key: `${index}`, label, kind: "text", width: `${100 / labels.length}%` }))}
          rows={rows}
          rowHeight={40}
          headerHeight={36}
        />
      ) : kind === "chart" ? (
        <SkChart height={height} />
      ) : kind === "fields" ? (
        <div className="grid grid-cols-1 gap-4 p-3 sm:grid-cols-2">
          {labels.map(label => <div key={label} className="space-y-2"><span className="text-xs text-dark-text3">{label}</span><SkBlock width="100%" height={32} /></div>)}
        </div>
      ) : kind === "media" ? (
        <div className="grid gap-3 p-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: rows }, (_, index) => <div key={index} className="space-y-2"><SkBlock width="100%" height={height} /><SkBlock width="70%" height={10} /></div>)}
        </div>
      ) : kind === "paragraph" ? (
        <div className="space-y-3 p-3">{Array.from({ length: rows }, (_, index) => <SkBlock key={index} width={index === rows - 1 ? "65%" : "100%"} height={10} />)}</div>
      ) : (
        <div className="divide-y divide-dark-border p-2">
          {Array.from({ length: rows }, (_, index) => (
            <div key={index} className="flex items-center gap-3 py-3">
              {avatar && <SkBlock width={32} height={32} className="shrink-0" />}
              <div className="flex min-w-0 flex-1 flex-col gap-2"><SkBlock width="64%" height={11} /><SkBlock width="42%" height={8} /></div>
              <SkBlock width={54} height={22} />
            </div>
          ))}
        </div>
      )}
    </PageSkeleton>
  );
}
