import { Check, ExternalLink, Mail, MapPin, Phone, StickyNote } from "lucide-react";
import type { ReactNode } from "react";
import type { CustomerLinksDraft, WListFieldCtx } from "../types";
import { CardSlot } from "./ProfileBodies";
import { remainingLinkFields } from "../customerDirectory";

const CONTACT_FIELDS = [
  { key: "second_email", label: "Second Email", type: "email", placeholder: "second@email.com", icon: <Mail size={13} /> },
  { key: "second_phone", label: "Second Phone", type: "tel", placeholder: "(555) 555-5555", icon: <Phone size={13} /> },
  { key: "other_link", label: "Other Link", type: "url", placeholder: "https://...", icon: <ExternalLink size={13} /> },
] as const;

function ContactCard({ ctx, title, icon, children }: { ctx: WListFieldCtx; title: string; icon: ReactNode; children: ReactNode }) {
  return <section aria-label={title} className="rounded-md border border-dark-border bg-dark-bg2 p-3 sm:p-4">
    <div data-profile-card-header className="mb-3 flex flex-wrap items-center gap-2 border-b border-dark-border pb-3">
      {ctx.cardControls?.drag}
      <h3 className="flex min-w-0 flex-1 items-center gap-2 text-xs font-semibold text-dark-text">
        {icon}<span className="truncate">{title}</span>
      </h3>
      {ctx.canEditDetails && <button type="button" className="btn-primary shrink-0 disabled:opacity-50"
        disabled={ctx.savingLinks} aria-busy={ctx.savingLinks} onClick={() => ctx.onSaveLinks(ctx.customer?.customer_name)}>
        <Check size={12} aria-hidden />{ctx.savingLinks ? "Saving…" : "Save Link"}
      </button>}
      {ctx.cardControls?.actions}
    </div>
    {children}
  </section>;
}

function ContactField({ ctx, field, label, icon, type, placeholder }: {
  ctx: WListFieldCtx; field: keyof CustomerLinksDraft; label: string; icon: ReactNode; type?: string; placeholder: string;
}) {
  const inputProps = { value: ctx.linksDraft[field], readOnly: !ctx.canEditDetails, placeholder, "aria-label": label };
  const onChange = (value: string) => ctx.setLinksDraft(previous => ({ ...previous, [field]: value }));
  return <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-dark-text2">
    <span className="inline-flex items-center gap-1.5">{icon}{label}</span>
    {type ? <input {...inputProps} type={type} className="input-field h-9 min-w-0 w-full px-2.5 text-xs" onChange={event => onChange(event.target.value)} />
      : <textarea {...inputProps} rows={3} className="input-field min-h-[72px] min-w-0 w-full resize-y px-2.5 py-2 text-xs leading-5" onChange={event => onChange(event.target.value)} />}
  </label>;
}

function AddressField({ ctx }: { ctx: WListFieldCtx }) {
  return <ContactField ctx={ctx} field="other_address" label="Other Address" placeholder="Extra address" icon={<MapPin size={13} aria-hidden />} />;
}

function OtherDetailsField({ ctx }: { ctx: WListFieldCtx }) {
  return <ContactField ctx={ctx} field="notes" label="Other Details" placeholder="Any other link, address, or contact detail" icon={<StickyNote size={13} aria-hidden />} />;
}

export function LinkContactBody({ ctx, includeExtra = false }: { ctx: WListFieldCtx; includeExtra?: boolean }) {
  const displayedKeys = ctx.linkKeysInDetails?.(ctx.customer) ?? [];
  const fields = remainingLinkFields(CONTACT_FIELDS, displayedKeys);
  return <ContactCard ctx={ctx} title="Link" icon={<ExternalLink size={14} aria-hidden />}>
    {fields.length > 0 && <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
      {fields.map(({ key, ...field }) => <ContactField key={key} ctx={ctx} field={key} {...field} />)}
    </div>}
    {includeExtra && <div className={`${fields.length ? "mt-3 " : ""}grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3`}>
      {!displayedKeys.includes("other_address") && <AddressField ctx={ctx} />}
      <OtherDetailsField ctx={ctx} />
    </div>}
  </ContactCard>;
}

export function OtherAddressBody({ ctx }: { ctx: WListFieldCtx }) {
  if (ctx.linkKeysInDetails?.(ctx.customer).includes("other_address")) return ctx.cardControls ? <CardSlot ctx={ctx}>{null}</CardSlot> : null;
  return <ContactCard ctx={ctx} title="Other Address" icon={<MapPin size={14} aria-hidden />}><AddressField ctx={ctx} /></ContactCard>;
}

export function OtherDetailsBody({ ctx }: { ctx: WListFieldCtx }) {
  return <ContactCard ctx={ctx} title="Other Details" icon={<StickyNote size={14} aria-hidden />}><OtherDetailsField ctx={ctx} /></ContactCard>;
}
