export type GmcIssueOccurrence = {
  offer_id: string;
  variant_id: string;
  sku: string;
  title: string;
  feed_label: string;
  countries: string[];
  channel: string;
  servability: string;
};

export type GmcIssueOffer = {
  offer_id: string;
  variant_id: string;
  sku: string;
  title: string;
  feed_label: string;
  countries: string[];
  impacts: string[];
  channels: { name: string; countries: string[]; impact: string }[];
  report_count: number;
};

/** Count offers once while preserving each channel's country and impact. */
export function groupGmcIssueOffers(occurrences: GmcIssueOccurrence[]): GmcIssueOffer[] {
  const offers = new Map<string, GmcIssueOffer>();
  for (const row of occurrences) {
    const key = row.offer_id || JSON.stringify([row.variant_id, row.feed_label]);
    let offer = offers.get(key);
    if (!offer) {
      offer = { offer_id: row.offer_id, variant_id: row.variant_id, sku: row.sku, title: row.title, feed_label: row.feed_label, countries: [], impacts: [], channels: [], report_count: 0 };
      offers.set(key, offer);
    }
    offer.report_count += 1;
    offer.sku ||= row.sku;
    offer.title ||= row.title;
    const rowCountries = [...new Set(row.countries)].sort();
    offer.countries = [...new Set([...offer.countries, ...rowCountries])].sort();
    if (!offer.impacts.includes(row.servability)) offer.impacts.push(row.servability);
    if (!offer.channels.some(channel => channel.name === row.channel && channel.impact === row.servability && JSON.stringify(channel.countries) === JSON.stringify(rowCountries))) {
      offer.channels.push({ name: row.channel, countries: rowCountries, impact: row.servability });
    }
  }
  return [...offers.values()];
}
