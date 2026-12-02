import type { ReactNode } from "react";
import type { DirectoryProfile } from "./customerDirectory";

/* ── W List component contract ─────────────────────────────────
 * One shape passed to every pushable component, so a body can be rendered
 * three places without knowing which: inside its own popup tab, on the popup's
 * Overview (surface `overview2`), and on the Whiteboard tab (surface
 * `overview1`). They render identically in all three — the card is what
 * changes size, never the body.
 *
 * It is deliberately one wide context object rather than per-component props.
 * These bodies are lifted out of a 4,700-line page whose state they still
 * share; threading twenty individual props through the registry, the push
 * filter and the canvas would be the same coupling with more places to get it
 * wrong. The Designer's `FieldBodyProps` makes the same trade.
 */

export type CustomerLinksDraft = {
  second_email: string;
  second_phone: string;
  /* One box per platform. These were a single "other_link" until a Faire shop
     turned up with a website, a Facebook page and a TikTok as well as its
     Instagram — three values for one slot, so two of them had nowhere to live
     and were left sitting on a read-only enrichment pill. */
  instagram_link: string;
  website_link: string;
  facebook_link: string;
  tiktok_link: string;
  other_link: string;
  other_address: string;
  notes: string;
};

/** What a store's directory sheet knows about one shop. Split the way the
 *  popup renders it: business facts on Customer Info, social links on Link.
 *  Every field is optional — a sheet fills roughly half of them for any given
 *  account, and the cards draw only what is actually there.
 *
 *  Four stores feed this ONE shape: FAIRE, TDO, WDO and KOS each have their own
 *  workbook spelling the same facts differently ("Public Emails" / "Additional
 *  Email" / "Emails Found Online"), and `services/customer_directory.py` maps
 *  every one of them onto the canonical names below. The popup therefore never
 *  learns which workbook a value came out of, which is the point. */
export type CustomerDirectoryDetails = {
  customer_id?: number | null;
  /** Every customer_master id this answer was resolved for (one per store). */
  customer_ids?: number[];
  review_fields?: string[];
  /** Which store's directory this came from. */
  store: string;
  local_customer_id: string;
  customer_name: string;
  company: string;
  /** "enriched" | "needs_review" | "not_found" — how sure the run was. */
  result_status: string;
  business: Partial<Record<
    | "place_title" | "place_address" | "place_phone"
    | "website_url" | "website_business_name"
    | "public_emails" | "public_phones" | "public_addresses"
    | "contact_page_url" | "about_page_url", string>>;
  links: Partial<Record<
    | "instagram_url" | "facebook_url" | "linkedin_url"
    | "tiktok_url" | "pinterest_url" | "youtube_url" | "x_url", string>>;
  /** The address the enrichment run was given — normally a copy of the one on
   *  the record, and worth showing only where it differs. */
  input_address?: string;
  /** The store's own profile fields for this customer, from its directory
   *  sheet. These fill a Customer Details box the record has left EMPTY —
   *  and are compared against one it has filled, so nothing shows twice.
   *  Most of IA, KOS and WDO has no company or phone on the record at all. */
  inputs?: Partial<Record<
    "input_company" | "input_email" | "input_phone" | "input_address" | "input_country", string>>;
  /** Email-resolved fallback from the uploaded recipient export. */
  recipient?: DirectoryProfile["recipient"];
  synced_at: string;
  sheet_url: string;
};

export type WListFieldCtx = {
  /** The customer the popup is open on, or the one the card is bound to. */
  customer: any;
  /** Full order history, fetched on demand — never carried by the list. */
  orders: any[];

  // ── permissions ──
  canEditDetails: boolean;
  canEditNotes: boolean;

  /** The directory enrichment for the open customer, or null when no sheet
   *  covers them — a customer in a store with no workbook (IA), or one the
   *  enrichment run drew a blank on. */
  directoryDetails?: CustomerDirectoryDetails | null;

  // ── Link tab ──
  linksDraft: CustomerLinksDraft;
  linkKeysInDetails?: (customer: any) => readonly string[];
  setLinksDraft: (next: CustomerLinksDraft | ((prev: CustomerLinksDraft) => CustomerLinksDraft)) => void;
  savingLinks: boolean;
  onSaveLinks: (customerName: string) => void;

  // ── Notes tab ──
  privateNote: string;
  setPrivateNote: (v: string) => void;
  onPrivateNoteChange: (customerKey: string, v: string) => void;
  savingPrivateNote: boolean;
  customerKey: string;

  agentNote: string;
  setAgentNote: (v: string) => void;
  onAgentNoteChange: (customerName: string, v: string) => void;
  savingAgentNote: boolean;

  // ── Work tab ──
  workOrdersSlot: ReactNode;

  // ── Analytics tab ──
  analyticsSlot: ReactNode;
  /** The graph (with its KPI tiles) on its own. */
  analyticsChartSlot?: ReactNode;
  /** The Styles Bought sheet on its own. */
  analyticsStylesSlot?: ReactNode;

  /** Display values the PAGE owns: city/state are derived from several address
   *  fields and the phone is US-formatted there. Passed in rather than
   *  re-derived, so a pushed Profile card and the popup always agree. */
  detailFormat?: { city: string; state: string; phone: string };

  /** The Customer Details section itself, rendered by the page so the movable
   *  card shows the real thing — same state, same handlers, same editing —
   *  rather than a read-only lookalike that would drift from it. */
  detailsSlot?: ReactNode;
  renderDetailsSlot?: (cardActions: ReactNode, fieldId: string) => ReactNode;
  cardControls?: { drag: ReactNode; actions: ReactNode };

  /** ONE TILE PER FIELD, keyed by field id ("email", "country", ...), rendered
   *  by the page from the same descriptor list the Customer Info grid uses.
   *
   *  This is what lets a single field be pushed to Overview on its own. The
   *  card does not re-implement the tile — it draws the page's, so a pushed
   *  "Email" card and the Email box on the tab are the same markup, the same
   *  state and the same edit behaviour, and cannot drift apart. */
  detailFieldSlots?: Record<string, ReactNode>;

  /** Whole tabs, rendered by the page for the same reason `detailsSlot` is:
   *  a pinned tab must BE that tab, not a second implementation of it. */
  reachHowToSlot?: ReactNode;
  reachOutsSlot?: ReactNode;
  /** The log and form only — the same tab without its channel strip. */
  reachLogSlot?: ReactNode;
  orderDetailsSlot?: ReactNode;
};

/** Which popup tab a component was lifted out of. Overview is excluded on
 *  purpose: it is the surface things are pushed *to*, not a source.
 *  `profile` is the Customer Details block that lives on the Overview tab
 *  but is a SOURCE, not part of the drop surface. */
/** The popup tab a component belongs to. These ARE the tab keys, so the
 *  Add Components menu is a picture of the popup rather than a list that drifts
 *  from it — which is exactly how "Work" survived in the menu months after that
 *  tab became Reach Outs. */
export type WListFieldTab = "profile" | "reach" | "work" | "analytics" | "notes";

export type WListFieldDef = {
  id: string;
  label: string;
  /** Content that is inherently wide — a multi-column grid, a chart. It keeps
   *  the full lane in every preset; squeezed into half a column it collapses
   *  its own columns and reads as broken, which is not a choice a layout button
   *  should be able to make. */
  wide?: boolean;
  /** Always on Overview and not removable — it can be moved and resized like
   *  any other card, but it is part of the tab rather than an optional extra,
   *  so it carries no remove control and is not offered in Add Components. */
  permanent?: boolean;
  tab: WListFieldTab;
  /** Kept resolvable for layouts that already hold it, but not offered in the
   *  catalogue any more. Retiring a component must not blank a card somebody
   *  has had on their Overview for months. */
  hidden?: boolean;
  /** Adds a WHOLE tab rather than one piece of it, so it opens larger — the
   *  card is a tab's worth of content and a standard box would have it
   *  scrolling from the moment it lands. */
  wholeTab?: boolean;
  /** Shorter name for the Add Components menu, where the group heading already
   *  says which tab it is ("Main" under Analytics). `label` stays the full name
   *  for dialogs and the Recycle Bin, where there is no heading. */
  menuLabel?: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
  Body: React.FC<{ ctx: WListFieldCtx }>;
};
