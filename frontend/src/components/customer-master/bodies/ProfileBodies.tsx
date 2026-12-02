import type { ReactNode } from "react";
import { Building2, Mail, MapPin, Phone, UserRound } from "lucide-react";
import type { WListFieldCtx } from "../types";

/* ── The popup Overview tab's "Customer Details", as pushable components ──────
 * These are the cards that used to exist ONLY inside the popup. Lifting them
 * into the registry is what lets a customer's details be moved around Overview 2
 * and pinned to the Whiteboard alongside Work, Analytics, Link and Notes.
 *
 * They are deliberately READ-ONLY here. Editing stays in the popup, behind its
 * Edit/Save/Cancel control: a card sitting on a shared whiteboard is a thing you
 * READ at a glance, and putting a live, always-editable address field on a
 * canvas invites edits nobody meant to make — with no obvious place to undo them.
 *
 * `formatPhone` is passed in rather than imported so this file stays free of the
 * 5,000-line page it was lifted out of.
 */

export type DetailCard = {
  label: string;
  value: string | null | undefined;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
  /** Light + dark pair. Never one without the other: a tint chosen for the dark
   *  sheet is unreadable on the light one, which is how themed cards break. */
  skin: string;
  ink: string;
  multiline?: boolean;
};

/** One source of truth for what a customer's details ARE, shared by the popup's
 *  editable grid and the read-only card below, so the two cannot drift apart. */
export function customerDetailCards(
  c: any,
  fmt: { city: string; state: string; phone: string },
): DetailCard[] {
  return [
    { label: "Company", value: c?.customer_company, Icon: Building2,
      skin: "border-blue-200 bg-blue-50/70 dark:border-blue-500/25 dark:bg-blue-500/[0.08]",
      ink:  "text-blue-700 dark:text-blue-300" },
    { label: "Email", value: c?.customer_email, Icon: Mail,
      skin: "border-cyan-200 bg-cyan-50/70 dark:border-cyan-500/25 dark:bg-cyan-500/[0.08]",
      ink:  "text-cyan-700 dark:text-cyan-300" },
    { label: "Phone", value: fmt.phone, Icon: Phone,
      skin: "border-emerald-200 bg-emerald-50/70 dark:border-emerald-500/25 dark:bg-emerald-500/[0.08]",
      ink:  "text-emerald-700 dark:text-emerald-300" },
    { label: "City", value: fmt.city, Icon: MapPin,
      skin: "border-sky-200 bg-sky-50/70 dark:border-sky-500/25 dark:bg-sky-500/[0.08]",
      ink:  "text-sky-700 dark:text-sky-300" },
    { label: "State", value: fmt.state, Icon: MapPin,
      skin: "border-violet-200 bg-violet-50/70 dark:border-violet-500/25 dark:bg-violet-500/[0.08]",
      ink:  "text-violet-700 dark:text-violet-300" },
    { label: "Address", value: c?.customer_address, Icon: MapPin, multiline: true,
      skin: "border-amber-200 bg-amber-50/70 dark:border-amber-500/25 dark:bg-amber-500/[0.08]",
      ink:  "text-amber-700 dark:text-amber-300" },
  ];
}

/** The card shell every pushable body shares, so a pinned Profile card and a
 *  pinned Notes card are recognisably the same kind of object on the canvas.
 *  Exported because that promise only holds if every such body actually uses
 *  it — a second, near-identical shell elsewhere is how the two drift. */
export function Shell({ title, subtitle, Icon, children, controls }: {
  title: string; subtitle?: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
  children: ReactNode;
  controls?: WListFieldCtx["cardControls"];
}) {
  return (
    <div className="flex h-full flex-col rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-sm transition-colors hover:border-slate-300 dark:border-indigo-500/25 dark:bg-gradient-to-br dark:from-indigo-500/[0.07] dark:via-indigo-500/[0.02] dark:to-transparent dark:shadow-lg dark:shadow-indigo-500/[0.04] dark:hover:border-indigo-500/40">
      <div data-profile-card-header className="mb-3 flex items-center gap-2 border-b border-slate-200 pb-3 dark:border-indigo-500/15">
        {controls?.drag}
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-indigo-200 bg-indigo-50 dark:border-indigo-500/25 dark:bg-indigo-500/15">
          <Icon size={13} className="text-indigo-600 dark:text-indigo-300" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[11px] font-bold uppercase leading-none tracking-wider text-indigo-700 dark:text-indigo-300">{title}</div>
          {subtitle && <div className="mt-0.5 truncate text-[9px] text-slate-500 dark:text-indigo-400/60">{subtitle}</div>}
        </div>
        {controls?.actions}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}

/** Page-rendered sections keep their own content and get the same canvas controls. */
export function CardSlot({ ctx, children, className = "" }: { ctx: WListFieldCtx; children: ReactNode; className?: string }) {
  if (!ctx.cardControls) return <div className={`h-full min-w-0 overflow-auto ${className}`}>{children}</div>;
  return <div className={`flex h-full min-h-0 min-w-0 flex-col ${className}`}>
    {ctx.cardControls && <div data-profile-card-header className="mb-3 flex shrink-0 items-center gap-2">
      {ctx.cardControls.drag}<span className="flex-1" />{ctx.cardControls.actions}
    </div>}
    <div className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</div>
  </div>;
}

export function CustomerDetailsBody({ ctx }: { ctx: WListFieldCtx }) {
  const c = ctx.customer;

  /* When the page hands over the real section, draw that. The composed fallback
     below only exists for surfaces that do not pass one (the Whiteboard), where
     a read-only summary is the right thing anyway. */
  if (ctx.detailsSlot) {
    return <CardSlot ctx={ctx}>{ctx.detailsSlot}</CardSlot>;
  }

  const cards = customerDetailCards(c, {
    city: ctx.detailFormat?.city ?? "",
    state: ctx.detailFormat?.state ?? "",
    phone: ctx.detailFormat?.phone ?? (c?.customer_phone || ""),
  });

  return (
    <Shell title="Customer Details" subtitle={c?.customer_name || undefined} Icon={UserRound} controls={ctx.cardControls}>
      {/* `auto-fit` rather than a fixed column count: this card is resized by
          hand on the canvas, so it has to reflow to whatever width it is given
          instead of overflowing at small sizes. */}
      <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fit,minmax(150px,1fr))]">
        {cards.map(card => (
          <div
            key={card.label}
            className={`rounded-xl border p-2.5 ${card.skin} ${card.multiline ? "sm:col-span-2" : ""}`}
          >
            <div className={`mb-1.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-wider ${card.ink}`}>
              <card.Icon size={11} /> {card.label}
            </div>
            <div className="break-words text-[12px] font-semibold leading-relaxed text-slate-800 dark:text-dark-text">
              {card.value || <span className="font-normal text-slate-400 dark:text-dark-text3">Not set</span>}
            </div>
          </div>
        ))}
      </div>
    </Shell>
  );
}

/* ── One field, one card ───────────────────────────────────────
 * The Customer Info tab used to be a single indivisible block: you could push
 * "Customer Details" to Overview, all eight fields of it, or nothing. If all
 * someone wants on their Overview is the phone number, that was not on offer.
 *
 * `detailFieldBody` turns one field id into a registry body. It draws the
 * PAGE'S tile — `ctx.detailFieldSlots[id]` — rather than a copy, which is the
 * whole point: a pushed Email card is the Email box from the tab, with the same
 * value, the same read-only rules and the same inline editing when the section
 * is being edited. There is no second implementation to fall out of step.
 *
 * The Shell fallback below only renders where the page supplies no slots — the
 * Whiteboard surface — where a quiet read-only summary is the right answer
 * anyway rather than an empty card that looks broken.
 */
export function detailFieldBody(
  id: string,
  title: string,
  Icon: React.ComponentType<{ size?: number; className?: string }>,
  read: (c: any, fmt: { city: string; state: string; phone: string }) => string | null | undefined,
) {
  function FieldBody({ ctx }: { ctx: WListFieldCtx }) {
    const slot = ctx.detailFieldSlots?.[id];
    if (slot) return <CardSlot ctx={ctx}>{slot}</CardSlot>;

    const c = ctx.customer;
    const value = read(c, {
      city: ctx.detailFormat?.city ?? "",
      state: ctx.detailFormat?.state ?? "",
      phone: ctx.detailFormat?.phone ?? (c?.customer_phone || ""),
    });
    return (
      <Shell title={title} subtitle={c?.customer_name || undefined} Icon={Icon} controls={ctx.cardControls}>
        <div className="break-words text-[13px] font-semibold leading-relaxed text-slate-800 dark:text-dark-text">
          {value || <span className="font-normal text-slate-400 dark:text-dark-text3">Not set</span>}
        </div>
      </Shell>
    );
  }
  /* Named so React DevTools and any error boundary report "CompanyBody", not
     eight identical "FieldBody" frames. */
  FieldBody.displayName = `${title.replace(/\s+/g, "")}Body`;
  return FieldBody;
}
