import { AtSign, BarChart3, Building2, CalendarDays, ExternalLink, FileText, Globe2, MapPin, Package, Phone, Send, Shirt, StickyNote, Store, UserRound, Users } from "lucide-react";
import { AgentNotesBody, ManagerNotesBody } from "./bodies/NotesBodies";
import { LinkContactBody, OtherAddressBody, OtherDetailsBody } from "./bodies/LinksBodies";
import { WorkOrdersBody } from "./bodies/WorkBodies";
import { AnalyticsChartBody, AnalyticsStylesBody, AnalyticsTabBody } from "./bodies/AnalyticsBodies";
import { CustomerDetailsBody, detailFieldBody } from "./bodies/ProfileBodies";
import { FaireBusinessBody, FaireLinksBody } from "./bodies/FaireBodies";
import { CustomerInfoTabBody, LinkTabBody, NotesTabBody, OrderDetailsBody, ReachHowToBody, ReachOutsLogBody, ReachOutsOnlyBody } from "./bodies/TabBodies";
import type { WListFieldDef, WListFieldTab } from "./types";

/* ── The W List component catalogue ────────────────────────────
 * The same idea as `components/panel/registry.tsx`: adding a component means
 * one object here plus one body function, and the push filter, both Overview
 * surfaces and the saved layout all pick it up with no further wiring.
 *
 * Every entry is a piece of the customer popup — Customer Details, Work,
 * Analytics, Link or Notes. Overview is not a source: it is one of the two
 * surfaces these get pushed *to*, the other being the Whiteboard tab.
 *
 * `profile.details` is no longer `permanent`. Customer Details now lives
 * statically on its own Customer Info tab, so pinning a second, undeletable
 * copy to the popup Overview would show the same block twice and leave one of
 * them un-removable. As an ordinary card it is offered for BOTH surfaces in
 * Add Components (O1 Whiteboard and O2 Popup) and carries a remove control
 * like everything else.
 */
export const WLIST_FIELDS: WListFieldDef[] = [
  /* `wholeTab` entries push an entire popup tab. The menu lists each as "Main"
     with a `*`, first in its group. Their ids are the ones saved layouts
     already hold, so re-labelling them moves nobody's card. */
  { id: "profile.main",    label: "Customer Info — whole tab", menuLabel: "Main", tab: "profile", Icon: UserRound, wide: true, wholeTab: true, Body: CustomerInfoTabBody },
  { id: "profile.details", label: "Customer Details", tab: "profile", Icon: UserRound, wide: true, Body: CustomerDetailsBody },

  /* ── The same box, field by field ────────────────────────────
     `profile.details` above is all eight fields as one wide card. These are the
     same fields individually, so someone who only wants the phone number on
     their Overview can have exactly that instead of a block of eight.

     None carries `wide`: a single value does not need a full lane, so they take
     the standard card width and the surface auto-flows them, measuring their
     real height. Each Body draws the page's own tile (see `detailFieldBody`),
     so these are not lookalikes — they ARE the boxes from the Customer Info
     tab. */
  { id: "profile.company", label: "Company",        tab: "profile", Icon: Building2,    Body: detailFieldBody("company", "Company",        Building2,    c => c?.customer_company) },
  { id: "profile.email",   label: "Email",          tab: "profile", Icon: AtSign,       Body: detailFieldBody("email",   "Email",          AtSign,       c => c?.customer_email) },
  { id: "profile.phone",   label: "Phone",          tab: "profile", Icon: Phone,        Body: detailFieldBody("phone",   "Phone",          Phone,        (c, f) => f.phone || c?.customer_phone) },
  { id: "profile.city",    label: "City",           tab: "profile", Icon: MapPin,       Body: detailFieldBody("city",    "City",           MapPin,       (_c, f) => f.city) },
  { id: "profile.state",   label: "State",          tab: "profile", Icon: MapPin,       Body: detailFieldBody("state",   "State",          MapPin,       (_c, f) => f.state) },
  { id: "profile.address", label: "Address",        tab: "profile", Icon: MapPin,       Body: detailFieldBody("address", "Address",        MapPin,       c => c?.customer_address) },
  { id: "profile.country", label: "Country",        tab: "profile", Icon: Globe2,       Body: detailFieldBody("country", "Country",        Globe2,       c => c?.customer_country) },
  { id: "profile.since",   label: "Customer Since", tab: "profile", Icon: CalendarDays, Body: detailFieldBody("since",   "Customer Since", CalendarDays, c => c?.customer_since_override || c?.first_order_date) },
  /* The Link section, now part of Customer Info (it was its own tab until
     11 Sep). Ids keep their `links.` prefix because saved Overview layouts
     reference them. */
  { id: "links.all",       label: "Link",           tab: "profile", Icon: ExternalLink, wide: true, Body: LinkTabBody },
  { id: "links.contact",   label: "Contact Links",  tab: "profile", Icon: ExternalLink, Body: LinkContactBody },
  { id: "links.address",   label: "Other Address",  tab: "profile", Icon: MapPin,       Body: OtherAddressBody },
  { id: "links.details",   label: "Other Details",  tab: "profile", Icon: StickyNote,   Body: OtherDetailsBody },
  /* RETIRED, NOT DELETED — same reasoning as `work.orders` below. These two
     drew the Faire enrichment as cards of their own, which repeated what
     Customer Details and the Link section already show. The enrichment
     now has exactly one home: the pills inside `links.all`, which carry only
     what the customer record does not already hold. Hidden from Add Components
     so nobody pins a duplicate; kept so an Overview that already holds one
     keeps rendering it instead of blanking. */
  { id: "faire.business",  label: "Faire Business Details", tab: "profile", Icon: Store, wide: true, hidden: true, Body: FaireBusinessBody },
  { id: "faire.links",     label: "Faire Social Links",     tab: "profile", Icon: Globe2, wide: true, hidden: true, Body: FaireLinksBody },
  /* ── The Reach Outs tab ────────────────────────────────────
     This tab used to be "Work", and the catalogue still said so long after the
     popup had changed — which is what the director hit: "Work" on offer for a
     tab that no longer exists, and nothing at all for the tab that replaced it.
     The two real pieces of Reach Outs are now here, in the order they appear on
     the tab itself. */
  { id: "reach.log",       label: "Work — whole tab", menuLabel: "Main", tab: "reach",  Icon: Send, wide: true, wholeTab: true, Body: ReachOutsLogBody },
  { id: "reach.howto",     label: "How To Reach Them", tab: "reach",  Icon: Phone,        wide: true, Body: ReachHowToBody },
  /* The log on its own — the tab minus the channel strip — so someone who
     already has "How To Reach Them" pinned is not forced to pin it twice. */
  { id: "reach.sheet",     label: "Reach Out Log",     tab: "reach",  Icon: Send,         wide: true, Body: ReachOutsOnlyBody },


  /* RETIRED, NOT DELETED. The Work tab is gone, so this is no longer offered —
     but anyone whose Overview already holds this card must keep seeing it, and
     removing the entry outright would resolve to nothing and blank their card. */
  { id: "work.orders",     label: "Work Orders",    tab: "work",      Icon: FileText,     wide: true, hidden: true, Body: WorkOrdersBody },
  { id: "analytics.main",  label: "Analytics — whole tab", menuLabel: "Main", tab: "analytics", Icon: Users, wide: true, wholeTab: true, Body: AnalyticsTabBody },
  { id: "analytics.chart", label: "Chart",          tab: "analytics", Icon: BarChart3,    wide: true, Body: AnalyticsChartBody },
  { id: "analytics.styles", label: "Style Bought",  tab: "analytics", Icon: Shirt,        wide: true, Body: AnalyticsStylesBody },
  /* Order Details was its own tab until 11 Sep; it now sits under Analytics.
     The id keeps its old `orders.` prefix because saved Overview layouts
     reference it. */
  { id: "orders.details",  label: "Order Details",  tab: "analytics", Icon: Package,      wide: true, Body: OrderDetailsBody },
  { id: "notes.all",       label: "Notes — whole tab", menuLabel: "Main", tab: "notes", Icon: StickyNote, wide: true, wholeTab: true, Body: NotesTabBody },
  { id: "notes.manager",   label: "Manager Notes",  tab: "notes",     Icon: StickyNote,   Body: ManagerNotesBody },
  { id: "notes.agent",     label: "Agent Notes",    tab: "notes",     Icon: Users,        Body: AgentNotesBody },
];

export const WLIST_FIELD_BY_ID: Record<string, WListFieldDef> =
  Object.fromEntries(WLIST_FIELDS.map(f => [f.id, f]));

/* The group headings ARE the popup's tab names. "Customer Details" was the
   odd one out — the tab is called Customer Info, so the menu was naming a group
   after one of the cards inside it. */
export const WLIST_TAB_LABEL: Record<WListFieldTab, string> = {
  profile: "Customer Info",
  reach: "Work",
  work: "Work",
  analytics: "Analytics",
  notes: "Notes",
};

/* Same order as the tab strip, so the menu can be read against the popup. */
export const WLIST_TAB_ORDER: WListFieldTab[] = ["profile", "reach", "analytics", "notes", "work"];

/** The popup tab key each component came from, so a tab can render its own
 *  members without repeating the list. */
export const fieldsForTab = (tab: WListFieldTab) => WLIST_FIELDS.filter(f => f.tab === tab && !f.hidden);
