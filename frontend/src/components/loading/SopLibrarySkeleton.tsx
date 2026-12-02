import PageSkeleton from "../ui/PageSkeleton";
import { SkBlock } from "../ui/SkeletonPrimitives";

export default function SopLibrarySkeleton({ name = "SOP library" }: { name?: string }) {
  return <PageSkeleton name={name} variant="cards" className="!min-h-0 min-w-0 flex-1 rounded-xl">
    <div className="border-b border-dark-border px-4 py-3"><SkBlock width={220} height={10} /></div>
    <div className="space-y-5 p-4">
      <div className="grid items-center gap-5 md:grid-cols-2">
        <div className="space-y-4 py-2">
          <SkBlock width={180} height={9} />
          <SkBlock width="65%" height={28} />
          <SkBlock width="85%" height={10} />
          <SkBlock width="60%" height={10} />
        </div>
        <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
          <SkBlock width={160} height={9} />
          <div className="mt-4 grid grid-cols-3 gap-4">
            {[0, 1, 2].map(index => <div key={index} className="space-y-3">
              <SkBlock width={30} height={30} /><SkBlock width="80%" height={10} /><SkBlock width="95%" height={8} />
            </div>)}
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4 rounded-xl border border-dark-border bg-dark-bg2 p-4 md:grid-cols-4">
        {[0, 1, 2, 3].map(index => <div key={index} className="flex items-center gap-3">
          <SkBlock width={34} height={24} /><SkBlock width="55%" height={12} />
        </div>)}
      </div>
      <div className="space-y-3"><SkBlock width={210} height={16} /><SkBlock width={260} height={10} /><SkBlock width={280} height={32} /></div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => <div key={index} className="space-y-5 rounded-xl border border-dark-border bg-dark-bg2 p-5">
          <div className="flex justify-between"><SkBlock width={30} height={10} /><SkBlock width={40} height={20} /></div>
          <SkBlock width="65%" height={16} /><SkBlock width="55%" height={10} />
          <div className="flex items-center gap-3 border-t border-dark-border pt-4"><SkBlock width={24} height={24} className="!rounded-full" /><SkBlock width="45%" height={10} /></div>
        </div>)}
      </div>
    </div>
  </PageSkeleton>;
}
