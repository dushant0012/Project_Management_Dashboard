import {
  AtSign, Building2, ExternalLink, Facebook, Globe2, Info, Instagram, Linkedin,
  MapPin, Phone, Plus, Store, Youtube,
} from "lucide-react";
import type { CustomerLinksDraft, CustomerDirectoryDetails, WListFieldCtx } from "../types";
import { Shell } from "./ProfileBodies";

/* ── Faire: the business behind the buyer name ─────────────────
 * A Faire row arrives with a contact name, a company string and one phone
 * number. These two cards carry what an enrichment sheet found out about the
 * shop itself — where the storefront is, what it is called publicly, and where
 * to find it on Instagram.
 *
 * READ-ONLY, and deliberately kept apart from the Link tab's own fields. Those
 * are typed by hand; these are scraped. Merging them would mean a re-sync could
 * quietly overwrite somebody's correction, with nothing on screen to say which
 * value came from where. So they sit as their own cards, sourced and dated, and
 * the hand-typed fields stay the reader's.
 *
 * Both draw nothing at all when there is no enrichment for this customer, which
 * is the ordinary case for every non-Faire account in the list.
 */

/* ── Telling "the same fact again" from "a fact we did not have" ──────────
 * The enrichment sheet and the customer record overlap heavily: a shop's phone
 * is usually the phone already on file, and its storefront address is usually
 * the address already on file, written differently. Printing both is not extra
 * information — it is the same information twice, and it pushes the genuinely
 * new details (a website, an Instagram) off the bottom of the card.
 *
 * So every enrichment value is compared against what the customer record
 * already holds, and only what SURVIVES that comparison is shown.
 *
 * The comparison is per KIND, because "the same" means different things:
 *   phone    — the last ten digits, so (865) 380-4002 and 8653804002 are one.
 *   email    — case-folded.
 *   address  — punctuation dropped and the usual abbreviations expanded, so
 *              "332 S Calderwood St, Alcoa, TN 37701" matches
 *              "332 South Calderwood Street Alcoa, TN 37701".
 *   text     — letters and digits only, so "Katie's Kloset" matches
 *              "katies kloset".
 */
const digits = (value: string) => value.replace(/\D+/g, "");

const ADDRESS_WORDS: Record<string, string> = {
  st: "street", str: "street", rd: "road", ave: "avenue", av: "avenue",
  dr: "drive", ln: "lane", blvd: "boulevard", ct: "court", pl: "place",
  hwy: "highway", pkwy: "parkway", ste: "suite", apt: "apartment",
  n: "north", s: "south", e: "east", w: "west",
  ne: "northeast", nw: "northwest", se: "southeast", sw: "southwest",
};

function normalise(kind: "phone" | "email" | "address" | "text", value: string): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (kind === "phone") return digits(raw).slice(-10);
  if (kind === "email") return raw.toLowerCase();
  if (kind === "address") {
    return raw
      .toLowerCase()
      .replace(/[.,#]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map(word => ADDRESS_WORDS[word] ?? word)
      .join(" ");
  }
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** A sheet field can carry several values in one cell. Split before comparing,
 *  or one new number hidden behind a known one is dropped with it. */
const splitValues = (value: string) =>
  String(value || "").split(/[;,|]|\s{2,}/).map(v => v.trim()).filter(Boolean);

/** Everything the sheet knows that the customer record does NOT already say. */
export function faireExtras(details: CustomerDirectoryDetails | null | undefined, customer: any) {
  if (!details) return { business: [] as { key: string; label: string; value: string }[], links: [] as { key: string; label: string; value: string }[] };

  const known = (kind: "phone" | "email" | "address" | "text", values: (string | null | undefined)[]) =>
    new Set(values.map(v => normalise(kind, String(v || ""))).filter(Boolean));

  const knownPhones = known("phone", [customer?.customer_phone]);
  const knownEmails = known("email", [customer?.customer_email]);
  const knownAddresses = known("address", [customer?.customer_address]);
  const knownText = known("text", [customer?.customer_company, customer?.customer_name]);

  const KIND: Record<string, "phone" | "email" | "address" | "text"> = {
    place_phone: "phone", public_phones: "phone",
    public_emails: "email",
    place_address: "address", public_addresses: "address",
    place_title: "text", website_business_name: "text",
  };
  const SEEN: Record<string, Set<string>> = {
    phone: knownPhones, email: knownEmails, address: knownAddresses, text: knownText,
  };

  const business: { key: string; label: string; value: string }[] = [];
  for (const tile of BUSINESS_TILES) {
    const raw = details.business[tile.key];
    if (!raw) continue;
    const kind = KIND[tile.key as string];
    if (!kind) {
      // A URL — nothing on the customer record to collide with.
      business.push({ key: tile.key as string, label: tile.label, value: raw });
      continue;
    }
    /* Kept value by value, so "(865) 380-4002, (865) 555-1111" keeps the one
       that is new and drops the one already on file. */
    const fresh = splitValues(raw).filter(part => {
      const norm = normalise(kind, part);
      if (!norm || SEEN[kind].has(norm)) return false;
      SEEN[kind].add(norm);   // and never twice within the sheet either
      return true;
    });
    if (fresh.length) business.push({ key: tile.key as string, label: tile.label, value: fresh.join(", ") });
  }

  const links = LINK_TILES
    .filter(tile => details.links[tile.key])
    .map(tile => ({ key: tile.key as string, label: tile.label, value: details.links[tile.key] as string }));

  return { business, links };
}

/** How sure the enrichment run was. Worth showing — `needs_review` is two
 *  thirds of the sheet, and a reader acting on an address deserves to know the
 *  match was not confirmed. */
const STATUS_TONE: Record<string, { label: string; skin: string }> = {
  enriched: {
    label: "Verified",
    skin: "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/35 dark:bg-emerald-500/10 dark:text-emerald-300",
  },
  needs_review: {
    label: "Needs review",
    skin: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-300",
  },
};

function StatusPill({ status }: { status: string }) {
  const tone = STATUS_TONE[status];
  if (!tone) return null;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-[1px] text-[9px] font-bold uppercase tracking-wider ${tone.skin}`}
      title={
        status === "enriched"
          ? "The enrichment run matched this shop with confidence."
          : "The enrichment run found this, but could not confirm the match. Check before acting on it."
      }
    >
      <Info size={9} /> {tone.label}
    </span>
  );
}

/* One tile per fact, the same shape `customerDetailCards` draws on the Customer
   Info tab — so a Faire tile and a Company tile read as the same kind of thing. */
type Tile = {
  key: keyof CustomerDirectoryDetails["business"];
  label: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
  skin: string;
  ink: string;
  multiline?: boolean;
  href?: (value: string) => string;
};

const BUSINESS_TILES: Tile[] = [
  { key: "place_title", label: "Storefront", Icon: Store,
    skin: "border-blue-200 bg-blue-50/70 dark:border-blue-500/25 dark:bg-blue-500/[0.08]",
    ink: "text-blue-700 dark:text-blue-300" },
  { key: "website_business_name", label: "Business Name", Icon: Building2,
    skin: "border-violet-200 bg-violet-50/70 dark:border-violet-500/25 dark:bg-violet-500/[0.08]",
    ink: "text-violet-700 dark:text-violet-300" },
  { key: "place_phone", label: "Storefront Phone", Icon: Phone,
    skin: "border-emerald-200 bg-emerald-50/70 dark:border-emerald-500/25 dark:bg-emerald-500/[0.08]",
    ink: "text-emerald-700 dark:text-emerald-300",
    href: value => `tel:${value.replace(/[^\d+]/g, "")}` },
  { key: "public_phones", label: "Public Phones", Icon: Phone,
    skin: "border-teal-200 bg-teal-50/70 dark:border-teal-500/25 dark:bg-teal-500/[0.08]",
    ink: "text-teal-700 dark:text-teal-300" },
  { key: "public_emails", label: "Public Emails", Icon: AtSign,
    skin: "border-cyan-200 bg-cyan-50/70 dark:border-cyan-500/25 dark:bg-cyan-500/[0.08]",
    ink: "text-cyan-700 dark:text-cyan-300" },
  { key: "website_url", label: "Website", Icon: Globe2,
    skin: "border-indigo-200 bg-indigo-50/70 dark:border-indigo-500/25 dark:bg-indigo-500/[0.08]",
    ink: "text-indigo-700 dark:text-indigo-300", href: value => value },
  { key: "place_address", label: "Storefront Address", Icon: MapPin, multiline: true,
    skin: "border-amber-200 bg-amber-50/70 dark:border-amber-500/25 dark:bg-amber-500/[0.08]",
    ink: "text-amber-700 dark:text-amber-300" },
  { key: "public_addresses", label: "Public Addresses", Icon: MapPin, multiline: true,
    skin: "border-orange-200 bg-orange-50/70 dark:border-orange-500/25 dark:bg-orange-500/[0.08]",
    ink: "text-orange-700 dark:text-orange-300" },
  { key: "contact_page_url", label: "Contact Page", Icon: ExternalLink,
    skin: "border-sky-200 bg-sky-50/70 dark:border-sky-500/25 dark:bg-sky-500/[0.08]",
    ink: "text-sky-700 dark:text-sky-300", href: value => value },
  { key: "about_page_url", label: "About Page", Icon: ExternalLink,
    skin: "border-slate-200 bg-slate-50/70 dark:border-slate-500/25 dark:bg-slate-500/[0.08]",
    ink: "text-slate-700 dark:text-slate-300", href: value => value },
];

/** X and Pinterest have no lucide glyph, so they borrow the generic one rather
 *  than shipping a near-miss icon that reads as the wrong brand. */
const LINK_TILES: { key: keyof CustomerDirectoryDetails["links"]; label: string; Icon: Tile["Icon"]; skin: string; ink: string }[] = [
  { key: "instagram_url", label: "Instagram", Icon: Instagram,
    skin: "border-pink-200 bg-pink-50/70 dark:border-pink-500/25 dark:bg-pink-500/[0.08]",
    ink: "text-pink-700 dark:text-pink-300" },
  { key: "facebook_url", label: "Facebook", Icon: Facebook,
    skin: "border-blue-200 bg-blue-50/70 dark:border-blue-500/25 dark:bg-blue-500/[0.08]",
    ink: "text-blue-700 dark:text-blue-300" },
  { key: "tiktok_url", label: "TikTok", Icon: ExternalLink,
    skin: "border-slate-200 bg-slate-50/70 dark:border-slate-500/25 dark:bg-slate-500/[0.08]",
    ink: "text-slate-700 dark:text-slate-300" },
  { key: "linkedin_url", label: "LinkedIn", Icon: Linkedin,
    skin: "border-sky-200 bg-sky-50/70 dark:border-sky-500/25 dark:bg-sky-500/[0.08]",
    ink: "text-sky-700 dark:text-sky-300" },
  { key: "pinterest_url", label: "Pinterest", Icon: ExternalLink,
    skin: "border-rose-200 bg-rose-50/70 dark:border-rose-500/25 dark:bg-rose-500/[0.08]",
    ink: "text-rose-700 dark:text-rose-300" },
  { key: "youtube_url", label: "YouTube", Icon: Youtube,
    skin: "border-red-200 bg-red-50/70 dark:border-red-500/25 dark:bg-red-500/[0.08]",
    ink: "text-red-700 dark:text-red-300" },
  { key: "x_url", label: "X", Icon: ExternalLink,
    skin: "border-zinc-200 bg-zinc-50/70 dark:border-zinc-500/25 dark:bg-zinc-500/[0.08]",
    ink: "text-zinc-700 dark:text-zinc-300" },
];

/** A tile is drawn only when it has a value. Half these columns are empty for
 *  any given shop, and a grid of "Not set" boxes buries the two that are
 *  filled — which is the opposite of what this card is for. */
function FactTile({ label, value, Icon, skin, ink, multiline, href }: {
  label: string; value: string; Icon: Tile["Icon"]; skin: string; ink: string;
  multiline?: boolean; href?: string;
}) {
  return (
    <div className={`rounded-xl border p-2.5 ${skin} ${multiline ? "sm:col-span-2" : ""}`}>
      <div className={`mb-1.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-wider ${ink}`}>
        <Icon size={11} /> {label}
      </div>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="block cursor-pointer break-all text-[12px] font-semibold leading-relaxed text-slate-800 underline decoration-dotted underline-offset-2 transition-colors duration-150 hover:text-indigo-600 dark:text-dark-text dark:hover:text-indigo-300"
          title={value}
        >
          {value}
        </a>
      ) : (
        <div className="break-words text-[12px] font-semibold leading-relaxed text-slate-800 dark:text-dark-text">{value}</div>
      )}
    </div>
  );
}

/* ── Provenance, without the link ─────────────────────────────────────────
 * This footer used to carry an "Open sheet" link straight to the Faire
 * enrichment spreadsheet. It has been removed on purpose: a raw sheet URL
 * hard-coded into a customer card is the one place in this product where a
 * source is NOT documented, and it bypassed the access rules the rest of the
 * app applies to its sources. The sheet now lives where every other source on
 * this dashboard lives — the Connections tab, with its own card (id, tab,
 * env var, row count, last sync), and its columns in Connection Sheet.
 *
 * What stays here is what the reader of THIS card needs: which sheet the values
 * came from, the account's own id, and when it was last read.
 */
function Sourced({ details }: { details: CustomerDirectoryDetails }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-200 pt-2 text-[9px] text-slate-500 dark:border-indigo-500/15 dark:text-dark-text3">
      <span>From the Faire details sheet</span>
      {details.local_customer_id && <span className="font-mono">#{details.local_customer_id}</span>}
      <span className="opacity-70">See Connections for the source</span>
    </div>
  );
}

/* Two entry points, one implementation. The popup renders the card directly
   with the details it already fetched; the registry renders it from `ctx` so it
   can be pinned to an Overview surface. Neither is a copy of the other. */
export function FaireBusinessCard({ details, customer, controls }: { details?: CustomerDirectoryDetails | null; customer?: any; controls?: WListFieldCtx["cardControls"] }) {
  /* Only the facts the customer record does not already carry. A shop's phone
     is usually the phone on file and its storefront address the address on
     file, written differently; printing both said nothing twice and buried the
     website and the socials underneath. */
  const extras = faireExtras(details, customer);
  const byKey = new Map(extras.business.map(item => [item.key, item.value]));
  const tiles = BUSINESS_TILES.filter(tile => byKey.has(tile.key as string));
  if (!details || tiles.length === 0) return controls ? <Shell title="Faire Business Details" Icon={Store} controls={controls}>{null}</Shell> : null;

  return (
    <Shell title="Faire Business Details" subtitle={details.company || details.customer_name || undefined} Icon={Store} controls={controls}>
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        <StatusPill status={details.result_status} />
      </div>
      <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fit,minmax(150px,1fr))]">
        {tiles.map(tile => {
          const value = byKey.get(tile.key as string) as string;
          return (
            <FactTile
              key={tile.key}
              label={tile.label}
              value={value}
              Icon={tile.Icon}
              skin={tile.skin}
              ink={tile.ink}
              multiline={tile.multiline}
              href={tile.href?.(value)}
            />
          );
        })}
      </div>
      <Sourced details={details} />
    </Shell>
  );
}

export function FaireLinksCard({ details, controls }: { details?: CustomerDirectoryDetails | null; controls?: WListFieldCtx["cardControls"] }) {
  const tiles = LINK_TILES.filter(tile => details?.links?.[tile.key]);
  if (!details || tiles.length === 0) return controls ? <Shell title="Faire Social Links" Icon={ExternalLink} controls={controls}>{null}</Shell> : null;

  return (
    <Shell title="Faire Social Links" subtitle={details.company || details.customer_name || undefined} Icon={ExternalLink} controls={controls}>
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        <StatusPill status={details.result_status} />
      </div>
      <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fit,minmax(150px,1fr))]">
        {tiles.map(tile => {
          const value = details.links[tile.key] as string;
          return (
            <FactTile
              key={tile.key}
              label={tile.label}
              value={value}
              Icon={tile.Icon}
              skin={tile.skin}
              ink={tile.ink}
              href={value}
            />
          );
        })}
      </div>
      <Sourced details={details} />
    </Shell>
  );
}

export function FaireBusinessBody({ ctx }: { ctx: WListFieldCtx }) {
  return <FaireBusinessCard details={ctx.directoryDetails} customer={ctx.customer} controls={ctx.cardControls} />;
}

export function FaireLinksBody({ ctx }: { ctx: WListFieldCtx }) {
  return <FaireLinksCard details={ctx.directoryDetails} controls={ctx.cardControls} />;
}

/* ── The sheet's extras, inside the Link section ──────────────────────────
 * Everything the enrichment found that the customer record does not already
 * say, rendered as coloured pills beside the fields it belongs with.
 *
 * READ-ONLY, and written into nothing. `customer_links` is this section's own
 * hand-typed store; syncing scraped values into it would silently overwrite a
 * correction on the next sheet read, with nothing on screen to say which value
 * came from where. So the pills sit alongside, sourced, and where one maps to
 * an EMPTY field they offer a one-press "Use" that fills the draft — the reader
 * still presses Save Link, and a field they have already filled is never
 * touched.
 */
const EXTRA_TONE: Record<string, string> = {
  website_url: "indigo", contact_page_url: "sky", about_page_url: "slate",
  place_phone: "emerald", public_phones: "teal", public_emails: "cyan",
  place_address: "amber", public_addresses: "orange",
  place_title: "blue", website_business_name: "violet",
  instagram_url: "pink", facebook_url: "blue", tiktok_url: "slate",
  linkedin_url: "sky", pinterest_url: "rose", youtube_url: "red", x_url: "zinc",
};

const PILL_SKIN: Record<string, string> = {
  indigo: "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/35 dark:bg-indigo-500/10 dark:text-indigo-300",
  sky:    "border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-500/35 dark:bg-sky-500/10 dark:text-sky-300",
  slate:  "border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-500/35 dark:bg-slate-500/10 dark:text-slate-300",
  emerald:"border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/35 dark:bg-emerald-500/10 dark:text-emerald-300",
  teal:   "border-teal-300 bg-teal-50 text-teal-700 dark:border-teal-500/35 dark:bg-teal-500/10 dark:text-teal-300",
  cyan:   "border-cyan-300 bg-cyan-50 text-cyan-700 dark:border-cyan-500/35 dark:bg-cyan-500/10 dark:text-cyan-300",
  amber:  "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-300",
  orange: "border-orange-300 bg-orange-50 text-orange-800 dark:border-orange-500/35 dark:bg-orange-500/10 dark:text-orange-300",
  blue:   "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-500/35 dark:bg-blue-500/10 dark:text-blue-300",
  violet: "border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-500/35 dark:bg-violet-500/10 dark:text-violet-300",
  pink:   "border-pink-300 bg-pink-50 text-pink-700 dark:border-pink-500/35 dark:bg-pink-500/10 dark:text-pink-300",
  rose:   "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/35 dark:bg-rose-500/10 dark:text-rose-300",
  red:    "border-red-300 bg-red-50 text-red-700 dark:border-red-500/35 dark:bg-red-500/10 dark:text-red-300",
  zinc:   "border-zinc-300 bg-zinc-50 text-zinc-700 dark:border-zinc-500/35 dark:bg-zinc-500/10 dark:text-zinc-300",
};

/** Which editable field an extra belongs in, when that field is still empty.
 *  The four platform links here are also adopted automatically when the popup
 *  opens (see the Faire adoption effect in CustomerMasterPage) — this map is
 *  what the manual "Use" button follows, and what decides whether a pill is
 *  still worth drawing at all. `other_link` is deliberately absent: it is the
 *  slot for whatever these boxes do not cover, and is left empty for a person
 *  to fill. */
const FILLS: Record<string, keyof CustomerLinksDraft> = {
  public_emails: "second_email",
  public_phones: "second_phone",
  place_phone: "second_phone",
  instagram_url: "instagram_link",
  website_url: "website_link",
  facebook_url: "facebook_link",
  tiktok_url: "tiktok_link",
  place_address: "other_address",
  public_addresses: "other_address",
};

/** Two link values meaning the same place: scheme, "www." and a trailing slash
 *  are not differences a reader cares about. */
const sameValue = (a: string, b: string) => {
  const strip = (v: string) => String(v || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  return Boolean(strip(a)) && strip(a) === strip(b);
};

export function FaireExtraDetails({ ctx }: { ctx: WListFieldCtx }) {
  const details = ctx.directoryDetails;
  const { business, links } = faireExtras(details, ctx.customer);
  /* A value that now sits in its own box above is not an "extra" any more.
     Instagram, Website, Facebook and TikTok are adopted into those boxes when
     the popup opens, so printing them again down here was the same link twice
     — which is exactly the duplication this section exists to avoid. What is
     left is what genuinely has no box: public emails and phones, the
     storefront, the public addresses. */
  const items = [...business, ...links].filter(item => {
    const field = FILLS[item.key];
    return !(field && sameValue(item.value, String(ctx.linksDraft?.[field] || "")));
  });
  if (!details || items.length === 0) return null;

  return (
    <div className="mt-4 border-t border-cyan-500/15 pt-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">From the Faire sheet</span>
        <span className="text-[10px] text-dark-text3">
          Only what the customer record does not already hold
        </span>
        <StatusPill status={details.result_status} />
      </div>

      <div className="flex flex-wrap gap-2">
        {items.map(item => {
          const skin = PILL_SKIN[EXTRA_TONE[item.key] ?? "slate"] ?? PILL_SKIN.slate;
          const fills: keyof CustomerLinksDraft | undefined = FILLS[item.key];
          /* Offered only into an EMPTY field. A value already typed here is
             somebody's decision and is not something a scrape may replace. */
          const canFill = Boolean(fills && ctx.canEditDetails && !String(ctx.linksDraft[fills] || "").trim());
          const isUrl = /^https?:\/\//i.test(item.value);
          return (
            <span key={item.key} className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] ${skin}`}>
              <span className="font-bold uppercase tracking-wider opacity-80">{item.label}</span>
              {isUrl ? (
                <a
                  href={item.value}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={item.value}
                  className="max-w-[220px] cursor-pointer truncate font-semibold underline decoration-dotted underline-offset-2 transition-colors duration-150 hover:opacity-80"
                >
                  {item.value.replace(/^https?:\/\//i, "").replace(/\/$/, "")}
                </a>
              ) : (
                <span className="max-w-[220px] truncate font-semibold" title={item.value}>{item.value}</span>
              )}
              {canFill && (
                <button
                  type="button"
                  onClick={() => fills && ctx.setLinksDraft(prev => ({ ...prev, [fills]: item.value }))}
                  title={`Put this in ${String(fills).replace(/_/g, " ")} — you still press Save Link`}
                  className="ml-0.5 inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded border border-current/30 px-1 py-[1px] text-[9px] font-bold uppercase tracking-wide transition-colors duration-150 hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <Plus size={9} /> Use
                </button>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
