import { FileText } from "lucide-react";
import { CardSlot } from "./ProfileBodies";
import type { WListFieldCtx } from "../types";

/* Work Orders.
 *
 * This one renders through a slot rather than owning its markup. The block it
 * replaces is bound to a dozen closures on the page — the kanban, the detail
 * drawer, the assign mode, the loader that fires when the tab opens — and
 * copying that JSX here would have meant copying those closures too, or
 * rewriting a working feature to move it. The page hands the finished element
 * in; this decides where it appears.
 *
 * The consequence is honest and visible: pushed to a surface with no customer
 * open, there is nothing to render, and the card says so rather than showing
 * an empty frame.
 */
export function WorkOrdersBody({ ctx }: { ctx: WListFieldCtx }) {
  if (!ctx.workOrdersSlot) return <EmptyCard label="Work Orders" controls={ctx.cardControls} />;
  /* Real height, like the Analytics card: the kanban sizes to its container,
     and in a card defaulting to ~300px the columns collapse to nothing and the
     card looks empty even with orders in it. It scrolls rather than forcing the
     card taller. */
  return <CardSlot ctx={ctx} className="min-h-[420px]">{ctx.workOrdersSlot}</CardSlot>;
}

export function EmptyCard({ label, controls }: { label: string; controls?: WListFieldCtx["cardControls"] }) {
  return (
    <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-dark-border2 bg-dark-bg/40 p-4 text-center">
      {controls && <div data-profile-card-header className="mb-2 flex w-full shrink-0 items-center gap-2">{controls.drag}<span className="flex-1" />{controls.actions}</div>}
      <FileText size={16} className="text-dark-text3" />
      <p className="text-[11px] font-semibold text-dark-text2">{label}</p>
      <p className="max-w-[220px] text-[10px] leading-snug text-dark-text3">
        Open a customer to fill this card — it reads whichever customer the popup is on.
      </p>
    </div>
  );
}
