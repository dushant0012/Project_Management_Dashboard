import ColorableTable from "../table/ColorableTable";
import { Fragment, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { channelName, CountryBadges, OfferIdentity, Pagination, StatusBadge, tableHeading } from "./GmcIssueCard";

export type GmcOffer = { offer_id: string; variant_id: string; sku: string; title: string; feed_label: string; issue_count: number; last_update: string | null; expiration: string | null; channels: { name: string; approved: string[]; disapproved: string[]; pending: string[] }[] };

export default function GmcAllOffers({ offers }: { offers: GmcOffer[] }) {
  const [query, setQuery] = useState("");
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [expandedOffer, setExpandedOffer] = useState<string | null>(null);
  const filtered = offers.filter(offer => (!issuesOnly || offer.issue_count > 0) && `${offer.sku} ${offer.title} ${offer.variant_id} ${offer.feed_label} ${offer.offer_id}`.toLowerCase().includes(query.trim().toLowerCase()));
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / 10)));
  return <section className="overflow-hidden rounded-xl border border-dark-border">
    <div className="flex flex-wrap items-center justify-between gap-3 p-4">
      <label className="flex items-center gap-2 rounded-lg border border-dark-border px-3 py-2 text-dark-text3"><Search size={14} /><input aria-label="Search all GMC offers" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} placeholder="Search SKU, variant or feed label" className="w-52 bg-transparent text-xs text-dark-text outline-none" /></label>
      <label className="flex items-center gap-2 text-xs text-dark-text2"><input type="checkbox" checked={issuesOnly} onChange={event => { setIssuesOnly(event.target.checked); setPage(1); }} className="accent-indigo-600" /> With issues only</label>
    </div>
    <div className="overflow-x-auto"><ColorableTable id="GmcAllOffers-1"><table className="w-full text-left text-xs"><thead className="bg-dark-bg2"><tr>{["Variant / SKU", "Feed label", "Channel status", "Issue reports"].map(label => <th key={label} className={tableHeading}>{label}</th>)}</tr></thead><tbody>
      {filtered.slice((currentPage - 1) * 10, currentPage * 10).map(offer => {
        const expanded = expandedOffer === offer.offer_id;
        return <Fragment key={offer.offer_id}><tr className="border-t border-dark-border/50 hover:bg-dark-bg3/50 h-10"><td className="px-2 py-2"><OfferIdentity {...offer} /></td><td className="px-2 py-2"><span className="rounded-md bg-dark-bg3 px-2 py-1 font-medium">{offer.feed_label}</span></td><td className="px-2 py-2"><button type="button" aria-expanded={expanded} onClick={() => setExpandedOffer(expanded ? null : offer.offer_id)} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1.5 font-medium text-indigo-600 hover:bg-indigo-500/10 dark:text-indigo-300">{offer.channels.length} channels <ChevronDown size={13} className={expanded ? "rotate-180" : ""} /></button></td><td className="px-2 py-2"><span className={offer.issue_count ? "font-semibold text-dark-text" : "text-dark-text3"}>{offer.issue_count || "None"}</span></td></tr>
        {expanded && <tr className="border-t border-dark-border/50 bg-dark-bg3/40"><td colSpan={4} className="p-4"><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{offer.channels.map(channel => <div key={channel.name} className="rounded-lg border border-dark-border bg-dark-bg2 p-3"><div className="mb-2 font-semibold text-dark-text">{channelName(channel.name)}</div><div className="space-y-2">{(["approved", "disapproved", "pending"] as const).filter(state => channel[state].length).map(state => <div key={state} className="flex flex-wrap items-center justify-between gap-2"><StatusBadge status={state} /><CountryBadges values={channel[state]} /></div>)}{!channel.approved.length && !channel.disapproved.length && !channel.pending.length && <StatusBadge status="unknown" />}</div></div>)}</div><div className="mt-3 space-y-1 break-all text-[10px] text-dark-text3"><div>Variant ID: {offer.variant_id} · Offer: {offer.offer_id}</div><div>Updated: {offer.last_update || "Not returned"} · Expires: {offer.expiration || "Not returned"}</div></div></td></tr>}</Fragment>;
      })}
      {!filtered.length && <tr><td colSpan={4} className="p-8 text-center text-dark-text3">No offers match your filters.</td></tr>}
    </tbody></table></ColorableTable></div>
    <Pagination page={currentPage} total={filtered.length} size={10} onChange={setPage} />
  </section>;
}
