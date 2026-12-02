import type { WListFieldCtx } from "../types";
import { CardSlot } from "./ProfileBodies";
import { EmptyCard } from "./WorkBodies";

/* Analytics — the revenue chart, the three KPI figures, the styles table and
 * the period/store toggles.
 *
 * Slot-rendered for the same reason Work Orders is, and more so: this block is
 * ~450 lines that close over the period state, the per-store toggle, a Recharts
 * tree, the aggregation that builds its series, and a style-drilldown modal.
 * Re-implementing it here to move it would risk the numbers, which is the one
 * thing on this page nobody can afford to have quietly change.
 *
 * It is a first-class registry entry regardless: it can be pushed to either
 * Overview, dragged, resized and removed like any other card.
 */
/** The graph and its KPI tiles, without the Styles Bought sheet. */
export function AnalyticsChartBody({ ctx }: { ctx: WListFieldCtx }) {
  if (!ctx.analyticsChartSlot) return <EmptyCard label="Chart" controls={ctx.cardControls} />;
  return <CardSlot ctx={ctx} className="min-h-[420px]">{ctx.analyticsChartSlot}</CardSlot>;
}

/** The Styles Bought sheet on its own. */
export function AnalyticsStylesBody({ ctx }: { ctx: WListFieldCtx }) {
  if (!ctx.analyticsStylesSlot) return <EmptyCard label="Style Bought" controls={ctx.cardControls} />;
  return <CardSlot ctx={ctx}>{ctx.analyticsStylesSlot}</CardSlot>;
}

/** The whole Analytics tab: everything above, then Order Details — the same
 *  order the tab itself shows them in. */
export function AnalyticsTabBody({ ctx }: { ctx: WListFieldCtx }) {
  return (
    <div className="flex h-full min-w-0 flex-col gap-4 overflow-auto">
      <AnalyticsBody ctx={ctx} />
      {ctx.orderDetailsSlot && <div className="min-w-0">{ctx.orderDetailsSlot}</div>}
    </div>
  );
}

export function AnalyticsBody({ ctx }: { ctx: WListFieldCtx }) {
  if (!ctx.analyticsSlot) return <EmptyCard label="Analytics" controls={ctx.cardControls} />;
  /* `min-h` matters: charts size to their container, and inside a card that
     defaults to ~300px the plot collapses to nothing and the card reads as
     empty. It still scrolls rather than forcing the card taller. */
  return <CardSlot ctx={ctx} className="min-h-[420px]">{ctx.analyticsSlot}</CardSlot>;
}
