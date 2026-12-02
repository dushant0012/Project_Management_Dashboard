import ColorableTable from "../table/ColorableTable";
import { Fragment, useId, useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Globe2, Package, Search } from "lucide-react";
import { groupGmcIssueOffers, type GmcIssueOccurrence } from "./gmcIssueOffers";

export type GmcIssue = { code: string; severity: string; description: string; detail: string; resolution: string; documentation: string; attribute: string; count: number; affected_offers: number; affected_variants: number; occurrences: GmcIssueOccurrence[] };
export const channelName = (name: string) => name.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());
export const smallButton = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2 text-xs font-medium text-dark-text2 transition-colors hover:bg-dark-bg3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:cursor-not-allowed disabled:opacity-40";
export const tableHeading = "px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-dark-text3";

export function CountryBadges({ values, limit }: { values: string[]; limit?: number }) {
  const unique = [...new Set(values)].sort();
  return <span className="inline-flex flex-wrap items-center gap-1" title={unique.join(", ")}>
    {unique.slice(0, limit).map(country => <span key={country} className="inline-flex items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 px-1.5 py-0.5 text-[10px] font-medium text-dark-text2"><Globe2 size={10} />{country}</span>)}
    {limit && unique.length > limit ? <span className="text-[10px] text-dark-text3">+{unique.length - limit}</span> : null}
    {!unique.length && <span className="text-xs text-dark-text3">Not specified</span>}
  </span>;
}

export function StatusBadge({ status }: { status: string }) {
  const color = /error|disapproved/.test(status) ? "bg-red-500/10 text-red-700 dark:text-red-300" : status === "approved" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : /warning|pending|demoted/.test(status) ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : "bg-dark-bg3 text-dark-text3";
  return <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-medium capitalize ${color}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />{status.replace(/_/g, " ")}</span>;
}

export function OfferIdentity({ sku, variant_id, title }: { sku: string; variant_id: string; title: string }) {
  return <div className="flex items-center gap-2.5"><span className="hidden rounded-lg bg-dark-bg3 p-2 text-dark-text3 sm:block"><Package size={15} /></span><div className="min-w-0"><div className="font-semibold text-dark-text">{sku || variant_id}</div><div className="mt-0.5 text-[11px] text-dark-text3">{title}</div></div></div>;
}

export function Pagination({ page, total, size, onChange }: { page: number; total: number; size: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return <div className="flex items-center justify-between gap-3 border-t border-dark-border px-4 py-3 text-[11px] text-dark-text3"><span>{total ? `${(page - 1) * size + 1}–${Math.min(page * size, total)} of ${total} offers` : "0 offers"}</span>{pages > 1 && <div className="flex items-center gap-2"><button type="button" className={smallButton} aria-label="Previous offers" disabled={page <= 1} onClick={() => onChange(page - 1)}><ChevronLeft size={14} /></button><span>{page} / {pages}</span><button type="button" className={smallButton} aria-label="Next offers" disabled={page >= pages} onClick={() => onChange(page + 1)}><ChevronRight size={14} /></button></div>}</div>;
}

export default function GmcIssueCard({ issue }: { issue: GmcIssue }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [expandedOffer, setExpandedOffer] = useState<string | null>(null);
  const id = useId();
  const offers = useMemo(() => groupGmcIssueOffers(issue.occurrences), [issue.occurrences]);
  const filtered = offers.filter(row => `${row.sku} ${row.title} ${row.variant_id} ${row.feed_label} ${row.countries.join(" ")}`.toLowerCase().includes(query.trim().toLowerCase()));
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / 8)));
  const issueCountries = issue.occurrences.flatMap(row => row.countries);
  const issueChannels = [...new Set(issue.occurrences.map(row => row.channel))];

  return <article className={`overflow-hidden rounded-xl border bg-dark-bg2 transition-colors ${open ? "border-indigo-500/30 shadow-sm" : "border-dark-border"}`}>
    <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open} aria-controls={id} className="flex w-full items-start gap-3 p-4 text-left transition-colors hover:bg-dark-bg3/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 sm:p-5">
      <span className={`mt-0.5 rounded-lg p-2 ${issue.severity === "error" ? "bg-red-500/10 text-red-600 dark:text-red-300" : "bg-amber-500/10 text-amber-600 dark:text-amber-300"}`}><AlertTriangle size={17} /></span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-semibold leading-relaxed text-dark-text">{issue.description || issue.code}</span><span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-dark-text3"><span>{offers.length} affected offers</span><span>{issue.affected_variants} variants</span><CountryBadges values={issueCountries} limit={3} /></span></span>
      <span className="flex shrink-0 items-center gap-2"><span className="hidden sm:inline"><StatusBadge status={issue.severity} /></span><ChevronDown size={16} className={`mt-1 text-dark-text3 transition-transform ${open ? "rotate-180" : ""}`} /></span>
    </button>
    {open && <div id={id} className="border-t border-dark-border">
      <div className="grid gap-5 bg-dark-bg3/40 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_250px]">
        <div>
          <h5 className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">About this issue</h5>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-dark-text2">{issue.detail || issue.description}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {issue.resolution && <span className="text-xs font-medium capitalize text-dark-text2">{issue.resolution === "merchant_action" ? "Merchant action required" : issue.resolution.replace(/_/g, " ")}</span>}
            {/^https?:\/\//i.test(issue.documentation) && <a href={issue.documentation} target="_blank" rel="noopener noreferrer" className={`${smallButton} text-indigo-600 dark:text-indigo-300`}>Google guidance <ExternalLink size={12} /></a>}
          </div>
          <div className="mt-4 text-[10px] text-dark-text3">Issue code <code className="ml-1 break-all rounded bg-dark-bg3 px-1.5 py-1">{issue.code}</code>{issue.attribute && <p className="mt-2">Attribute: {issue.attribute}</p>}</div>
        </div>
        <div className="rounded-lg border border-dark-border bg-dark-bg2 p-3">
          <h5 className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Affected countries</h5><CountryBadges values={issueCountries} />
          <h5 className="mb-2 mt-4 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Channels ({issueChannels.length})</h5><div className="flex flex-wrap gap-1.5">{issueChannels.map(channel => <span key={channel} className="rounded-md bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{channelName(channel)}</span>)}</div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-dark-border px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2 text-xs font-semibold text-dark-text">Affected offers <span className="rounded-md bg-indigo-500/10 px-2 py-0.5 text-indigo-600 dark:text-indigo-300">{offers.length}</span></div>
        <label className="flex items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-2.5 py-2 text-dark-text3"><Search size={13} /><input aria-label="Search affected offers" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} placeholder="Search SKU or country" className="w-40 bg-transparent text-xs text-dark-text outline-none" /></label>
      </div>
      <div className="overflow-x-auto"><ColorableTable id="GmcIssueCard-1"><table className="w-full text-left text-xs"><thead className="bg-dark-bg2"><tr>{["Variant / SKU", "Market", "Channels", "Impact"].map(label => <th key={label} className={tableHeading}>{label}</th>)}</tr></thead><tbody>
        {filtered.slice((currentPage - 1) * 8, currentPage * 8).map(row => {
          const key = row.offer_id || `${row.variant_id}:${row.feed_label}`;
          const expanded = expandedOffer === key;
          return <Fragment key={key}><tr className="border-t border-dark-border/50 hover:bg-dark-bg3/50 h-10"><td className="px-2 py-2"><OfferIdentity {...row} /></td><td className="px-2 py-2" title={`Feed label: ${row.feed_label}`}><CountryBadges values={row.countries} />{!row.countries.includes(row.feed_label) && <div className="mt-1 text-[10px] text-dark-text3">Feed: {row.feed_label}</div>}</td><td className="px-2 py-2"><button type="button" aria-expanded={expanded} onClick={() => setExpandedOffer(expanded ? null : key)} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1.5 font-medium text-indigo-600 hover:bg-indigo-500/10 dark:text-indigo-300">{new Set(row.channels.map(channel => channel.name)).size} channels <ChevronDown size={13} className={expanded ? "rotate-180" : ""} /></button></td><td className="px-2 py-2"><div className="flex flex-wrap gap-1">{row.impacts.map(impact => <StatusBadge key={impact} status={impact} />)}</div></td></tr>
          {expanded && <tr className="border-t border-dark-border/50 bg-dark-bg3/40"><td colSpan={4} className="p-4"><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{row.channels.map((channel, index) => <div key={index} className="rounded-lg border border-dark-border bg-dark-bg2 p-3"><div className="mb-2 font-semibold text-dark-text">{channelName(channel.name)}</div><div className="flex flex-wrap items-center justify-between gap-2"><CountryBadges values={channel.countries} /><StatusBadge status={channel.impact} /></div></div>)}</div><div className="mt-3 break-all text-[10px] text-dark-text3">Variant ID: {row.variant_id} · Offer: {row.offer_id}</div></td></tr>}</Fragment>;
        })}
        {!filtered.length && <tr><td colSpan={4} className="p-6 text-center text-dark-text3">No offers match your search.</td></tr>}
      </tbody></table></ColorableTable></div>
      <Pagination page={currentPage} total={filtered.length} size={8} onChange={setPage} />
      <p className="border-t border-dark-border bg-dark-bg3/40 px-4 py-3 text-[11px] leading-relaxed text-dark-text3">{offers.length} unique offers · {issue.count} channel reports. Each offer appears once; expand its channels for the breakdown.</p>
    </div>}
  </article>;
}
