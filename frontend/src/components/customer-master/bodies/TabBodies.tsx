import type { WListFieldCtx } from "../types";
import { LinkContactBody } from "./LinksBodies";
import { AgentNotesBody, ManagerNotesBody } from "./NotesBodies";
import { CardSlot, CustomerDetailsBody } from "./ProfileBodies";

/* ── Whole-tab components ──────────────────────────────────────
 * Each of these puts an entire popup tab on an Overview surface. They follow
 * the same rule as every other body in this folder: the PAGE renders the real
 * section and hands it over through the context, so a pinned card is the tab
 * itself — same state, same handlers — rather than a copy that slowly stops
 * matching it.
 *
 * When no slot is supplied (the Whiteboard, which has no customer popup behind
 * it) they say so plainly instead of rendering an empty box that reads as
 * broken.
 */
function Placeholder({ title, hint, ctx }: { title: string; hint: string; ctx: WListFieldCtx }) {
  return (
    <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1 rounded-md border border-dashed border-dark-border bg-dark-bg2 p-4 text-center">
      {ctx.cardControls && <div data-profile-card-header className="mb-2 flex w-full shrink-0 items-center gap-2">{ctx.cardControls.drag}<span className="flex-1" />{ctx.cardControls.actions}</div>}
      <div className="text-[11px] font-bold text-dark-text2">{title}</div>
      <div className="max-w-[260px] text-[10px] leading-relaxed text-dark-text3">{hint}</div>
    </div>
  );
}

export function ReachHowToBody({ ctx }: { ctx: WListFieldCtx }) {
  if (ctx.reachHowToSlot) return <CardSlot ctx={ctx}>{ctx.reachHowToSlot}</CardSlot>;
  return <Placeholder ctx={ctx} title="How To Reach Them" hint="Open a customer to see and edit their preferred channels." />;
}

export function ReachOutsLogBody({ ctx }: { ctx: WListFieldCtx }) {
  if (ctx.reachOutsSlot) return <CardSlot ctx={ctx}>{ctx.reachOutsSlot}</CardSlot>;
  return <Placeholder ctx={ctx} title="Work"hint="Open a customer to log and read their outreach history." />;
}

export function ReachOutsOnlyBody({ ctx }: { ctx: WListFieldCtx }) {
  if (ctx.reachLogSlot) return <CardSlot ctx={ctx}>{ctx.reachLogSlot}</CardSlot>;
  return <Placeholder ctx={ctx} title="Reach Out Log" hint="Open a customer to log and read their outreach, without the channel strip." />;
}

export function OrderDetailsBody({ ctx }: { ctx: WListFieldCtx }) {
  if (ctx.orderDetailsSlot) return <CardSlot ctx={ctx}>{ctx.orderDetailsSlot}</CardSlot>;
  return <Placeholder ctx={ctx} title="Order Details" hint="Open a customer to see their full order history." />;
}

export function LinkTabBody({ ctx }: { ctx: WListFieldCtx }) {
  return <div className="h-full min-w-0 overflow-auto"><LinkContactBody ctx={ctx} includeExtra /></div>;
}

/** The whole Customer Info tab: the details box, then the Link section. */
export function CustomerInfoTabBody({ ctx }: { ctx: WListFieldCtx }) {
  return (
    <div className="flex h-full min-w-0 flex-col gap-3 overflow-auto">
      <CustomerDetailsBody ctx={ctx} />
      <LinkTabBody ctx={{ ...ctx, cardControls: undefined }} />
    </div>
  );
}

export function NotesTabBody({ ctx }: { ctx: WListFieldCtx }) {
  return (
    <div className="flex h-full min-w-0 flex-col gap-3 overflow-auto">
      <ManagerNotesBody ctx={ctx} />
      <AgentNotesBody ctx={{ ...ctx, cardControls: undefined }} />
    </div>
  );
}
