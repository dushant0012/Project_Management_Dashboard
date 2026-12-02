/* Loading shape of a bot-health page (HealthHub): the same audit boxes — header pills and controls,
   KPI row and the full-width Sheet / Board panel with its toolbar — so nothing jumps when data lands. */
import PageSkeleton, { type PageSkeletonProps } from "../ui/PageSkeleton";
import { SkBlock, SkInput } from "../ui/SkeletonPrimitives";
import "../task_management/template.css";
import "./health.css";

export default function HealthSkeleton({ name }: PageSkeletonProps) {
  return <PageSkeleton name={name}>
    <div className="tm-e tm-page oh-hub oh-skel">
      <div className="tm-top">
        <div className="tm-phead">
          <div className="tm-lead-pills">{[150, 168, 116].map(width => <SkBlock key={width} width={width} height={24} className="!rounded-full" />)}</div>
          <div className="tm-row"><SkInput width={240} /><SkBlock width={40} height={36} /><SkBlock width={196} height={34} /><SkBlock width={108} height={38} /></div>
        </div>
      </div>
      <div className="tm-scroll">
        <div className="tm-hub">
          <div className="tm-hkpis">
            {Array.from({ length: 5 }, (_, index) => <div key={index} className={`tm-hk ${index ? "" : "total"}`}><SkBlock width="56%" height={10} /><SkBlock width="34%" height={20} /></div>)}
            <div className="tm-hk wide"><SkBlock width="24%" height={10} />
              <div className="oh-nums">{Array.from({ length: 6 }, (_, index) => <div key={index}><SkBlock width="58%" height={9} /><SkBlock width={30} height={11} /></div>)}</div>
            </div>
          </div>
          <div className="au-grid">
            <div className="tm-hmain">
              <div className="tm-htools"><SkBlock width={160} height={34} /><SkBlock width={128} height={30} /><SkBlock width={96} height={30} /><SkBlock width={80} height={30} /><SkBlock width={72} height={30} /></div>
              {/* The board opens first, so its four columns load in place. */}
              <div className="oh-skel-board">{Array.from({ length: 4 }, (_, column) => <div key={column} className="oh-skel-col">
                <SkBlock width="58%" height={20} /><SkBlock width="78%" height={8} />
                {Array.from({ length: 3 - (column % 2) }, (_, card) => <SkBlock key={card} height={104} />)}
              </div>)}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </PageSkeleton>;
}
