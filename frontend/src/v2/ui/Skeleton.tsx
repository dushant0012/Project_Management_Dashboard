/** Grey pulsing shapes shown while a page loads, in place of a "Loading…" line. */
const bar = "animate-pulse rounded-md bg-dark-bg3";

export const Skel = ({ className = "" }: { className?: string }) => <div aria-hidden className={`${bar} ${className}`} />;

/** The row of slim finding cards. */
export function ListsSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5" aria-hidden>
      {[0, 1, 2, 3, 4].map((i) => <Skel key={i} className="h-11 rounded-xl" />)}
    </div>
  );
}

/** Cards or sheet rows: a table-like block while the records load. */
export function RowsSkeleton({ board }: { board?: boolean }) {
  return (
    <div role="status" aria-label="Loading" className="space-y-2">
      {board ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((c) => (
            <div key={c} className="space-y-2 rounded-xl border border-dark-border bg-dark-bg2 p-3">
              <Skel className="h-5 w-1/2" />
              {[0, 1, 2].map((r) => <Skel key={r} className="h-24 rounded-lg" />)}
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-2 rounded-xl border border-dark-border bg-dark-bg2 p-3">
          <Skel className="h-8" />
          {[0, 1, 2, 3, 4, 5].map((r) => <Skel key={r} className="h-10 opacity-70" />)}
        </div>
      )}
    </div>
  );
}

/** A whole page: title, tabs, cards and rows. */
export function PageSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="space-y-5 p-6">
      <div className="space-y-2">
        <Skel className="h-7 w-56" />
        <Skel className="h-4 w-80" />
      </div>
      <div className="flex gap-3">{[0, 1, 2, 3].map((i) => <Skel key={i} className="h-8 w-24" />)}</div>
      <ListsSkeleton />
      <Skel className="h-10 rounded-xl" />
      <RowsSkeleton />
    </div>
  );
}
