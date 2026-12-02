"""Customer directory — the business behind a customer name, per store.

WHY THIS EXISTS
---------------
A customer row reaches us with almost nothing on it: a contact name, a company
string, one phone number. The person reading the W List popup wants to know who
the shop actually IS — where the storefront is, what it is called publicly, and
where to find it on Instagram — and none of that comes back from Faire's API or
from Shopify.

An enrichment run fills that gap into a Google Sheet, one workbook per store.
This module is the bridge: it reads those sheets, keeps a local copy, and hands
a single customer's row to the popup.

FIVE STORES, FIVE WORKBOOKS, ONE SHAPE
--------------------------------------
This began as FAIRE only. TDO, WDO, KOS and IA were added on 16 Sep 2026, and
the temptation was to write four more modules beside this one. That was
rejected:
the value of this file is not the fetching, it is the ~200 lines of `_clean`
below — the markdown-image unwrapping, the ninety-odd page-furniture phrases,
the tracking-pixel URL patterns. Three copies of that is three places for a
shop to lose its name, and they would drift within a month.

So there is one engine and a table of SOURCES. A new store is a new entry in
`SOURCES` and nothing else.

EVERY SHEET SPELLS ITS COLUMNS DIFFERENTLY
------------------------------------------
The same fact is "Public Emails" in one workbook, "Additional Email" in the
next and "Emails Found Online" in the third. Each source therefore carries a
`columns` map from ITS header to the canonical name, and everything downstream
— the payload, the API, the popup — sees only the canonical one. The canonical
names are the FAIRE sheet's own, because they were here first and the frontend
already reads them.

WHAT "ADDITIONAL" MEANS, AND WHERE IT IS DECIDED
------------------------------------------------
The instruction from the TL is that only data we do NOT already have may be
shown. That rule is NOT enforced here, and deliberately so: this module cannot
see the customer record, only the sheet. It stores everything the sheet found,
and the popup drops what the record already holds — comparing phones by digits,
emails exactly, addresses by postcode, house number and street. That comparison
lives in `customerExtraFieldDefs` in `CustomerMasterPage.tsx`, has been tuned
against real data, and is the only place that decision is made.

Putting it here instead would have been worse in a way that is not obvious: a
value dropped at sync time is gone until the next sync, so a customer record
corrected afterwards would keep hiding a fact that had become new again.

THE SHEET TITLES ARE NOT THE STORE — READ THIS BEFORE REPOINTING
----------------------------------------------------------------
The workbook titled "WDO_Customer_Directory" holds TDO's customers. Its own
`Store` column reads TDO on all 817 rows, and all 817 of its names match
`customer_master` rows in store TDO against 12 in WDO. The untitled third
workbook is WDO's, on the same evidence (791 of 791). Verified against the live
table on 16 Sep 2026. `SOURCES` is keyed by the store whose customers the sheet
ACTUALLY holds, because that is the only thing the join can key on.

WHY A TABLE OF ITS OWN
----------------------
It would have been fewer lines to widen `customer_master` by twenty columns, or
to write the social links straight into its `customer_links` blob. Both were
rejected on purpose:

  * `customer_links` is the LINK TAB'S OWN store, typed by hand. Syncing scraped
    values into it would silently overwrite somebody's correction every time the
    sheet was re-read, and there would be no way to tell which was which.
  * `customer_master` is upserted by several syncs. Twenty enrichment-only
    columns sitting NULL on 11,000 other rows is a cost every one of those pays.

So this stays beside them: the sheet is the source of truth, the table is a
cache of it, and neither can damage the other. A re-sync replaces one store's
rows wholesale, which is safe precisely because nothing here is hand-edited.

MATCHING
--------
On `customer_name` WITHIN A STORE, compared case- and whitespace-insensitively.
The store half is not decoration: 114 of KOS's 432 names also exist in WDO as
different people, so a name-only join would attach one shop's storefront to
another shop's customer. The sheet's own `local_customer_id`, where it has one,
is carried through for traceability but is NOT the join key — it is the source
system's id, and `customer_master` is keyed by `(store, customer_name)`, which
is what the popup has in hand.
"""

from __future__ import annotations

import csv
from collections import Counter
import io
import re
import urllib.request
from datetime import datetime, timezone
from typing import Any

from config import settings
from database import background_sync_context, get_db


def _parse_sheet_url(url: str) -> tuple[str, str]:
    """The spreadsheet id and gid out of the configured URL.

    One env var holds the whole link, the way every other sheet in this app is
    configured, so the id and the gid can never drift apart from each other.
    A URL with no gid means the first tab, which Sheets numbers 0.
    """
    id_match = re.search(r"/d/([a-zA-Z0-9-_]+)", url or "")
    if not id_match:
        raise ValueError(f"FAIRE_DETAILS_SHEET_URL is not a Google Sheets URL: {url!r}")
    gid_match = re.search(r"[?#&]gid=(\d+)", url or "")
    return id_match.group(1), (gid_match.group(1) if gid_match else "0")


# ── The canonical column names ────────────────────────────────────────────
# The FAIRE sheet's own spelling, kept verbatim because it was here first and
# the frontend already reads these. Every other sheet is mapped ONTO these in
# `SOURCES` below, so nothing downstream has to know which workbook a value
# came out of.
BUSINESS_COLUMNS = (
    "place_title", "place_address", "place_phone",
    "website_url", "website_business_name",
    "public_emails", "public_phones", "public_addresses",
    "contact_page_url", "about_page_url",
)
LINK_COLUMNS = (
    "instagram_url", "facebook_url", "linkedin_url",
    "tiktok_url", "pinterest_url", "youtube_url", "x_url",
)
# What the enrichment run was GIVEN, as opposed to what it found.
#
# These were first treated as a copy of the customer record and never shown,
# and that hid real data. The record is often empty where the sheet is not —
# measured on 16 Sep 2026, the sheets fill 2,135 empty Address boxes (2,099 of
# them in TDO), 412 empty Country boxes, and a few dozen empty Company and
# Phone boxes across IA, WDO and KOS. So these columns do double duty:
#
#   * where the record HAS the value, they are what the popup compares against
#     (so the same fact is never offered twice), and
#   * where the record is EMPTY, they are what the Customer Details box shows.
#
# Every sheet spells them differently ("Phone" / "Original Phone" / "Customer
# Phone" / "phone"); `SOURCES` maps each onto these names.
PROFILE_INPUT_COLUMNS = (
    "input_company", "input_email", "input_phone", "input_address", "input_country",
)
INPUT_COLUMNS = ("input_customer_name", *PROFILE_INPUT_COLUMNS)
ALL_COLUMNS = (*INPUT_COLUMNS, *BUSINESS_COLUMNS, *LINK_COLUMNS)


class Source:
    """One store's directory, and how to read it.

    A source is a store plus ONE OR MORE TABS. Multiple tabs is not a
    generalisation for its own sake: KOS keeps its findings across two tabs
    covering different customers — 893 rows and 432, with only three names in
    common — so reading one would have dropped ~720 shops on the floor.

    `columns` maps THIS workbook's header text to a canonical name, and every
    tab of one workbook shares it. A header that is not in the map is ignored,
    which is what lets each sheet carry its own bookkeeping columns ("Research
    Status", "Record Status") without them reaching the popup.
    """

    __slots__ = ("store", "tabs", "columns", "env_var", "label")

    def __init__(self, store: str, urls: str, columns: dict[str, str | None],
                 env_var: str, label: str):
        self.store = store
        self.columns = columns
        self.env_var = env_var
        self.label = label
        # One env var holds every tab, comma separated, each a URL pasted
        # straight out of a browser. Splitting here rather than at the call
        # site means a store cannot end up with its id and its gid configured
        # in two places that disagree.
        self.tabs = [Tab(*_parse_sheet_url(url)) for url in _split_urls(urls)]
        if not self.tabs:
            raise ValueError(f"{env_var} holds no Google Sheets URL")

    @property
    def sheet_url(self) -> str:
        """The first tab, for anything that wants one link to the workbook."""
        return self.tabs[0].sheet_url


class Tab:
    """One tab of one workbook: the id and gid, and the two URLs built off them."""

    __slots__ = ("sheet_id", "gid")

    def __init__(self, sheet_id: str, gid: str):
        self.sheet_id = sheet_id
        self.gid = gid

    @property
    def export_url(self) -> str:
        return (
            f"https://docs.google.com/spreadsheets/d/{self.sheet_id}"
            f"/export?format=csv&gid={self.gid}"
        )

    @property
    def sheet_url(self) -> str:
        return f"https://docs.google.com/spreadsheets/d/{self.sheet_id}/edit?gid={self.gid}#gid={self.gid}"


def _split_urls(value: str) -> list[str]:
    """Comma-separated tab URLs. Blank entries are dropped rather than raising:
    a trailing comma in an env var is a typo, not a configuration change."""
    return [part.strip() for part in str(value or "").split(",") if part.strip()]


# The FAIRE sheet already uses the canonical names, so its map is an identity
# one. Written out rather than special-cased: one code path for four sheets.
_FAIRE_COLUMNS = {name: name for name in (*ALL_COLUMNS, "local_customer_id", "result_status")}

# ── TDO ───────────────────────────────────────────────────────────────────
# The workbook titled "WDO_Customer_Directory". Its own `Store` column says
# TDO; see the module docstring. It is the richest of the three: the only one
# besides FAIRE carrying separate public/contact columns.
_TDO_COLUMNS = {
    "Customer Name":         "input_customer_name",
    "Company":               "input_company",
    "Phone":                 "input_phone",
    "Address":               "input_address",
    "Country":               "input_country",
    "Website URL":           "website_url",
    "Website Business Name": "website_business_name",
    "Public Emails":         "public_emails",
    "Public Phones":         "public_phones",
    "Public Addresses":      "public_addresses",
    "Instagram URL":         "instagram_url",
    "Facebook URL":          "facebook_url",
    "LinkedIn URL":          "linkedin_url",
    "TikTok URL":            "tiktok_url",
    "Pinterest URL":         "pinterest_url",
    "YouTube URL":           "youtube_url",
    "X URL":                 "x_url",
    "Contact Page URL":      "contact_page_url",
    "About Page URL":        "about_page_url",
    "Research Status":       "result_status",
    "Email":                 "input_email",
    # "Email" maps to `input_email`, NOT to `public_emails`. It is the store's
    # own address for this customer — what the run was given, not what it
    # found. As `input_email` it fills an empty Email box and is compared
    # against a filled one; as `public_emails` it would have claimed, on every
    # row, to have discovered the address we started with.
}

# ── WDO ───────────────────────────────────────────────────────────────────
# The workbook with no store column. The plainest of the three, and the one
# that states the brief outright: it has ORIGINAL and ADDITIONAL columns, and
# only the additional ones are findings.
_WDO_COLUMNS = {
    "Customer Name":     "input_customer_name",
    "Company":           "input_company",
    "Country":           "input_country",
    "Original Email":    "input_email",      # what the store has on file
    "Original Phone":    "input_phone",      # ditto, and the popup compares on it
    "Additional Email":  "public_emails",    # what the run FOUND
    "Additional Phone":  "public_phones",
    "Website":           "website_url",
    "Instagram":         "instagram_url",
    "Facebook":          "facebook_url",
    "TikTok":            "tiktok_url",
    "YouTube":           "youtube_url",
    "Contact Page":      "contact_page_url",
    "About Page":        "about_page_url",
    "Result Status":     "result_status",
    # No address columns at all in this sheet, and no LinkedIn, Pinterest or X.
    # Absent is absent — nothing is invented to fill the shape.
}

# ── KOS ───────────────────────────────────────────────────────────────────
# The only one of the three that separates the STOREFRONT it found from the
# other public addresses, which is why `place_address` / `place_phone` appear
# here and not in the other two.
_KOS_COLUMNS = {
    "Customer Name":          "input_customer_name",
    "Company Name":           "input_company",
    "Customer Phone":         "input_phone",
    "Customer Address":       "input_address",
    "Country":                "input_country",
    "Website":                "website_url",
    "Website Business Name":  "website_business_name",
    "Store Address Found":    "place_address",
    "Store Phone Found":      "place_phone",
    "Emails Found Online":    "public_emails",
    "Phones Found Online":    "public_phones",
    "Addresses Found Online": "public_addresses",
    "Instagram":              "instagram_url",
    "Facebook":               "facebook_url",
    "LinkedIn":               "linkedin_url",
    "TikTok":                 "tiktok_url",
    "Pinterest":              "pinterest_url",
    "YouTube":                "youtube_url",
    "X (Twitter)":            "x_url",
    "Contact Page":           "contact_page_url",
    "About Page":             "about_page_url",
    "Record Status":          "result_status",
    "Customer Email":         "input_email",
    # To `input_email`, never `public_emails` — same reasoning as TDO's "Email".
}


# ── IA ────────────────────────────────────────────────────────────────────
# The only workbook besides FAIRE that already writes the canonical names, so
# most of this map is an identity one. The five INPUT columns are the
# exception: they arrive as plain "company" / "phone" / "address" / "country",
# and they are the run's inputs — what we gave it — not what it found. They map
# onto the `input_*` names so the popup compares against them instead of
# offering them back as discoveries.
_IA_COLUMNS: dict[str, str | None] = {
    **{name: name for name in (*BUSINESS_COLUMNS, *LINK_COLUMNS)},
    "input_customer_name": "input_customer_name",
    "company":             "input_company",
    "phone":               "input_phone",
    "address":             "input_address",
    "country":             "input_country",
    "result_status":       "result_status",
    "local_customer_id":   "local_customer_id",
    "email":               "input_email",
    # `email` goes to `input_email`, never `public_emails` — see TDO for why.
    # `store` is unmapped: it is the join key we pass in, not a fact to show.
}


SOURCES: dict[str, Source] = {
    "FAIRE": Source("FAIRE", settings.FAIRE_DETAILS_SHEET_URL, _FAIRE_COLUMNS,
                    "FAIRE_DETAILS_SHEET_URL", "Faire customer details"),
    "TDO":   Source("TDO", settings.TDO_DIRECTORY_SHEET_URLS, _TDO_COLUMNS,
                    "TDO_DIRECTORY_SHEET_URLS", "TDO customer directory"),
    "WDO":   Source("WDO", settings.WDO_DIRECTORY_SHEET_URLS, _WDO_COLUMNS,
                    "WDO_DIRECTORY_SHEET_URLS", "WDO customer directory"),
    "KOS":   Source("KOS", settings.KOS_DIRECTORY_SHEET_URLS, _KOS_COLUMNS,
                    "KOS_DIRECTORY_SHEET_URLS", "KOS customer directory"),
    "IA":    Source("IA", settings.IA_DIRECTORY_SHEET_URLS, _IA_COLUMNS,
                    "IA_DIRECTORY_SHEET_URLS", "IA customer directory"),
}

SHEET_TAB = settings.FAIRE_DETAILS_SHEET_TAB


def normalise_store(value: str | None) -> str:
    """`customer_master.store` as `SOURCES` keys it. Unknown stores — IA, and
    anything added later — return "", which every caller reads as "no directory
    for this customer" rather than as an error."""
    store = str(value or "").strip().upper()
    return store if store in SOURCES else ""


def match_key(value: str | None) -> str:
    """The join key: one customer name, stripped of case and inner spacing."""
    return re.sub(r"\s+", " ", str(value or "").strip()).lower()


# ── Scrape residue ────────────────────────────────────────────────────────
# The enrichment run reads live pages, and some of what it captures is markup
# rather than a fact: a Facebook tracking pixel arrives in `website_business_name`
# as `![](https://www.facebook.com/tr?ev=...&noscript=1)`, and it was being
# printed on the customer card as that shop's business name.
#
# These values are dropped rather than shown, because a field is better empty
# than wrong: a reader cannot act on "![](...)", and leaving it there makes
# every other value on the card look untrustworthy too.
# An image carries its ALT TEXT, and that is frequently the only place a shop's
# name appears — "![Glass Slipper Boutique](logo.png)" is a business name with a
# picture attached. The alt text is kept and the picture dropped, rather than
# throwing the pair away: 27 shops were losing their name to this.
_MARKDOWN_IMAGE = re.compile(r"!\[([^\]]*)\]\([^)]*\)")
_MARKDOWN_LINK = re.compile(r"\[([^\]]*)\]\(([^)]*)\)")

# The last word of a name may not be left dangling by the logo trim: "House of
# Logo" is a shop in Naas, and "House of" is not a name at all.
_DANGLING_WORDS = {"of", "the", "and", "a", "an", "at", "in", "for", "by", "my",
                   "our", "de", "du", "la", "le", "von", "der", "di", "y"}

# ── Page furniture that is not a business name ────────────────────────────
# `website_business_name` is scraped from whatever the page presented as its
# title, and on a badly-built site that is the cart, the cookie bar or the
# words "top of page". An audit of the live sheet found ~90 of these. They are
# matched WHOLE or by an unmistakable phrase — never as a loose substring, so
# "Home Boutique" and "The Cart Shop" survive.
_CHROME_WORDS = {
    "search", "logo", "logo main", "main logo", "menu", "cart", "close", "home",
    "icon", "image", "img", "picture", "photo", "banner", "header", "footer",
    "fbpx", "pixel", "spacer", "arrow", "chevron", "avatar", "thumbnail",
    "instagram", "facebook", "twitter", "pinterest", "youtube", "tiktok",
    "deutsch", "english", "loyalty program icon", "facebook icon blk",
    "top of page", "back to top", "skip to content", "skip to main content",
    "apple maps", "google maps", "store locator", "find a store", "locations",
    "hours", "opening hours", "store hours", "currency", "language",
    "faq", "faqs", "frequently asked questions", "more", "shop", "shop all",
    "about", "about us", "contact", "contact us", "our story", "welcome",
    "impressum", "imprint", "reviews", "gallery", "services", "appointments",
    "book an appointment", "my account", "account", "sign in", "log in",
    "your cart", "your cart is empty", "cart 0", "cart is empty", "view cart",
    "add to cart", "checkout", "continue shopping", "0 items", "no items",
    "javascript", "enable javascript", "your browser", "loading",
    "appointments", "profilo paginebianche", "directions", "newsletter",
    "shopping basket", "shopping bag", "departments", "contact information",
    "customer service", "returns", "shipping policy", "privacy policy",
    "terms", "terms of service", "size chart", "gift cards", "wishlist",
    "my wishlist", "search results", "page not found", "404", "coming soon",
    "under construction", "subscribe", "sign up", "quick links", "main menu",
    "follow us", "share this", "read more", "view all", "see all", "shop by",
}

# Phrases that are page furniture wherever they START a value. A title that
# begins "Signed in as:" or "* Facebook" is chrome whatever follows it.
# A page label with the real name after it: "Contact Us - Malibu Apartments" is
# a business called Malibu Apartments, filed under the page it was scraped from.
# The label is removed and the name kept — dropping the whole cell would lose
# the name, and keeping it whole files the shop under "Contact Us".
# Two shapes, and the difference matters. A TWO-WORD label ("Contact Us") can
# only be a page label, so a plain space after it is enough. A ONE-WORD label
# ("About", "Home") is also an ordinary first word — "About Time Boutique" is a
# shop — so it is only stripped when a real separator follows it.
_CHROME_LABEL = re.compile(
    r"^\s*(?:"
    r"(?:contact\s+us|about\s+us|welcome\s+to\s+our\s+store)\s*(?:[-–—|:,]\s*|\s+)"
    r"|(?:about|home|welcome|contact)\s*[-–—|:,]\s*"
    r")",
    re.I,
)

# Phrases that only ever appear in a sentence, never in a shop's name.
_SENTENCE_MARKERS = (
    "javascript", " is here", "are final sale", "final sale!", "no refunds",
    "free shipping on", "off your order", "use code", "sign up for", "subscribe to",
)

_CHROME_PREFIXES = (
    "signed in as", "logged in as", "welcome back", "skip to",
    "* facebook", "* instagram", "* twitter", "* pinterest",
    "free shipping", "free delivery", "shop now", "sale ", "% off",
    "click here", "call us", "call ", "text ", "tel:", "phone:",
    "we are closed", "we're closed", "closed for", "now closed",
    "book your appointment", "appointments only", "by appointment",
    "this site requires", "please enable", "you need to enable",
    "add to cart", "your cart", "cart (",
    "contact us today", "more than just", "welcome to our store",
    "just added to your cart", "added to cart", "item added", "translation missing",
    "hi. i'm", "hi, i'm", "hello. i'm", "location & contact", "location and contact",
    "all dresses", "all sales", "all orders", "prom 20", "sepertinya",
    "get directions", "opening times", "book now",
)

# Tracking endpoints, matched as a COMPLETE path rather than a prefix. The
# prefix form was a real bug: "facebook.com/tr" also matches
# "facebook.com/tropicaltansky", and three shops lost their Facebook page to it.
_JUNK_URL_PATTERNS = (
    re.compile(r"facebook\.com/tr[/?#]"),      # the Meta pixel, and only it
    re.compile(r"facebook\.com/tr$"),
    re.compile(r"google-analytics\.com"),
    re.compile(r"googletagmanager\.com"),
    re.compile(r"doubleclick\.net"),
    re.compile(r"/collect\?"),
)


def _looks_like_contact(text: str) -> bool:
    """A phone number, an email address or a web address — anything whose exact
    characters matter and which must never be rewritten as if it were prose."""
    stripped = text.strip()
    if "@" in stripped or "://" in stripped or stripped.startswith("www."):
        return True
    digits_only = re.sub(r"\D", "", stripped)
    # Mostly digits, and enough of them to be a phone number or a postcode line.
    return len(digits_only) >= 6 and len(digits_only) >= len(re.sub(r"\s", "", stripped)) * 0.6


def _clean(value: str | None, *, as_url: bool = False) -> str:
    """One cell, normalised and stripped of scrape residue.

    Order matters: image markup goes first (it has no readable text to keep),
    then a markdown link is collapsed, and only then is what is left judged as
    a value.

    `as_url` decides which half of a markdown link survives, and it matters:
    a link in `website_url` must collapse to its TARGET or the card renders an
    href of "Contact us", while a link in `website_business_name` must collapse
    to its LABEL, which is the name itself.
    """
    text = re.sub(r"\s+", " ", str(value or "").strip())
    if not text:
        return ""
    # Markdown the scrape kept: a list bullet ("* Home") or emphasis around a
    # whole value ("**You N Me Formal Boutique**"). Stripping one leading star
    # was not enough — it left "*You N Me Formal Boutique**", which is a shop
    # name nobody can search for.
    if not as_url:
        text = re.sub(r"^[*•·_\s]+|[*_\s]+$", "", text)
        # "Welcome to Blue Pearl Bridal" is a greeting wrapped around a name.
        # The greeting goes; the name stays.
        text = re.sub(r"^welcome\s+to\s+(?:our\s+)?", "", text, flags=re.I).strip()

    text = _MARKDOWN_IMAGE.sub(lambda m: f" {m.group(1).strip()} ", text)
    def _collapse(match: "re.Match[str]") -> str:
        label, target = match.group(1).strip(), match.group(2).strip()
        return (target or label) if as_url else (label or target)

    text = _MARKDOWN_LINK.sub(_collapse, text)
    # Collapsed and trimmed FIRST: the substitutions above leave padding, and
    # the two rules below are anchored to the end of the string.
    text = re.sub(r"\s+", " ", text).strip()
    # A filename that happened to be used as alt text: "Tinker Tailor.png" is a
    # shop, ".png" is not part of its name. Nor is the word an image file is
    # usually called after it — "Apricot Lane Boutique Logo" is the boutique.
    text = re.sub(r"\.(png|jpe?g|gif|svg|webp|avif)$", "", text, flags=re.I)
    # NEVER on a URL. "/house-of-logo" is a path, and trimming it produced a
    # 404; and never when what is left dangles — "House of Logo" is a shop, and
    # "House of" is not a name.
    if not as_url:
        trimmed = re.sub(r"[\s-]+(site\s+|header\s+|main\s+)?logo(\s+(black|white|dark|light))?$", "", text, flags=re.I).strip()
        if trimmed and trimmed.split()[-1].lower() not in _DANGLING_WORDS:
            text = trimmed

    # "Pippi-ModenPippi-ModenPippi-Moden" — a scrape that concatenated the same
    # title three times with no separator. Collapsed to one.
    #
    # ONLY ON A NAME, and this guard is not optional. Run over everything it
    # corrupted real data: the phone number 5097509769 contains "5097" twice in
    # a row and became 509769; "teamteam@example.com" became "team@example.com";
    # a URL path "/abcdabcd" lost half of itself. A number that repeats a run of
    # digits is a number, not a duplicated name.
    if not as_url and not _looks_like_contact(text):
        # `\S` keeps a real name that says a word twice — "Dee Dee Designs" —
        # because there the repeat is "Dee " and that contains a space. The unit
        # must also carry a LETTER, so a digit run can never be collapsed.
        text = re.sub(r"((?=\S*[a-z])\S{4,}?)\1{1,}", r"\1", text, flags=re.I)
        # The same, for a phrase with spaces — "L'Atelier du CoeurL'Atelier du
        # Coeur". Anchored to the WHOLE value, so it only fires when the entire
        # string is one thing said twice.
        text = re.sub(r"^((?=.*[a-z]).{4,}?)\1+$", r"\1", text, flags=re.I).strip()
    if not text:
        return ""

    lowered = text.lower()
    if any(pattern.search(lowered) for pattern in _JUNK_URL_PATTERNS):
        return ""
    if lowered in _CHROME_WORDS:
        return ""
    if not as_url and any(lowered.startswith(prefix) for prefix in _CHROME_PREFIXES):
        return ""
    # A sentence about a sale or a browser is not a business name wherever the
    # give-away phrase sits in it.
    if not as_url and any(marker in lowered for marker in _SENTENCE_MARKERS):
        return ""
    if not as_url:
        # The label goes, the name stays — and the result is judged again, so
        # "* Home" and "Contact Us - Appointments" still end up empty.
        stripped = _CHROME_LABEL.sub("", text).strip(" -–—|:,")
        if stripped and stripped.lower() not in _CHROME_WORDS:
            text = stripped
            lowered = text.lower()
        elif stripped != text:
            return ""
    # Nothing a person can read: no letter and no digit anywhere in it.
    if not any(character.isalnum() for character in lowered):
        return ""
    # A placeholder the scrape writes when it found the field but it was empty.
    if lowered in {"n/a", "na", "none", "null", "-", "--", "not found", "unknown"}:
        return ""
    return text


def ensure_schema(conn) -> None:
    """The cache table. Keyed by (store, match_key), not by name alone.

    The store half is load-bearing: 114 of KOS's 432 customer names also exist
    in WDO as different people. A name-only key would have let one store's sync
    overwrite another's row and hang a stranger's storefront on the popup.
    """
    conn.execute("""
        CREATE TABLE IF NOT EXISTS customer_directory_details (
            store             TEXT NOT NULL,
            match_key         TEXT NOT NULL,
            local_customer_id TEXT,
            customer_name     TEXT,
            company           TEXT,
            result_status     TEXT,
            payload           TEXT,
            synced_at         TEXT,
            PRIMARY KEY (store, match_key)
        )
    """)
    _adopt_legacy_faire_rows(conn)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS customer_directory_source_rows (
            store TEXT NOT NULL,
            gid TEXT NOT NULL,
            row_number INTEGER NOT NULL,
            match_key TEXT NOT NULL,
            payload TEXT NOT NULL,
            raw_cells TEXT NOT NULL,
            PRIMARY KEY (store, gid, row_number)
        )
    """)
    conn.execute("""CREATE INDEX IF NOT EXISTS idx_directory_source_identity
                    ON customer_directory_source_rows(store, match_key)""")


def _adopt_legacy_faire_rows(conn) -> None:
    """Carry the old FAIRE-only table's rows across, once.

    THE WINDOW THIS CLOSES
    Until 16 Sep 2026 this cache was `faire_customer_details`, FAIRE only, with
    no store column. Renaming the table without moving its rows would have left
    every Faire customer's card blank from the moment the new code deployed
    until the next sheet read succeeded — a real outage, and a silent one,
    because a missing enrichment row looks exactly like a customer the sheet
    never covered.

    Waiting for the background sync was not good enough: it runs 45 seconds
    after startup, and if the sheet's share link has since been revoked it never
    succeeds at all and the data is simply gone.

    Idempotent by construction. It copies only into rows that are not there
    (`INSERT OR IGNORE`), and only while the new table holds no FAIRE rows at
    all — so a sync that has already run is never overwritten by the older
    snapshot, and a second call does nothing.
    """
    try:
        legacy = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='faire_customer_details'"
        ).fetchone()
        if not legacy:
            return
        already = conn.execute(
            "SELECT 1 FROM customer_directory_details WHERE store = 'FAIRE' LIMIT 1"
        ).fetchone()
        if already:
            return
        conn.execute("""
            INSERT OR IGNORE INTO customer_directory_details
                (store, match_key, local_customer_id, customer_name, company,
                 result_status, payload, synced_at)
            SELECT 'FAIRE', match_key, local_customer_id, customer_name, company,
                   result_status, payload, synced_at
            FROM faire_customer_details
        """)
    except Exception:
        # Never fatal. This is a convenience that saves one sync's worth of
        # blank cards; a failure here must not stop the table being usable, and
        # the next successful sync repopulates FAIRE from the sheet regardless.
        pass


# ── Numbers that are not phone numbers ────────────────────────────────────
# The enrichment run reads live pages, and a "phone" column filled from a map
# widget or a Facebook embed collects things that are numeric and nothing else.
# An audit of the live sheets on 16 Sep 2026 found 1,223 of them in KOS alone —
# 22% of every phone value that store would have shown:
#
#   20140407073922    a page timestamp  (450 of these in KOS: 20% of the column)
#   100064153145352   a Facebook profile id                          (350: 16%)
#   2006-2010         a year range off an about page                  (96:  4%)
#   113.622727        a latitude, lifted from a store-locator map     (32:  1%)
#
# The column is not "phones the run found" so much as "every number on the
# page". That is a problem to fix in the scraper, not here — this only stops
# the unambiguous residue reaching a card.
#
# Each one reaches the popup as a phone number, because it is digits and
# nothing else, and a card offering someone a page id to ring is worse than a
# card with no phone on it at all.
#
# THE RULE IS DELIBERATELY NARROW, because the cost of over-reaching is a real
# shop's real number disappearing with no way to notice:
#
#   * a decimal coordinate — no phone is written with a decimal point
#   * a year range — "2006-2010" is a term of service, not a number to ring
#   * more than 15 digits — E.164 caps a phone number at 15, worldwide
#   * fewer than 7 digits — too short to dial anywhere
#   * 13+ digits, BARE, not starting "00" — a number somebody typed arrives
#     with a "+", a space, a dash or brackets. One that arrives as an unbroken
#     13-digit run was read off a page, not typed by a person. The "00"
#     exception matters: 00351213588800 is a real Gibraltar landline written
#     the international way, and five of those exist across the sheets.
#
# Measured before it was written: this drops 1,187 values in KOS, 7 in TDO,
# 1 in WDO and ZERO in FAIRE — so no Faire card can change because of it.
# ONE dot, then four or more decimals. Anchored whole, which is what keeps a
# real number safe: "609.733.5878" is a phone written with dots and has TWO of
# them, so `\d{3,}$` can never reach the end of it. A single long decimal —
# "113.622727", "4038.9959508" — is a map reading and nothing else.
_COORDINATE = re.compile(r"^[-+]?\d+\.\d{3,}$")
_BARE_DIGITS = re.compile(r"^\d+$")
# "2006-2010", "1913 - 1995". A dash makes these look like a dialable number to
# any rule that only counts digits, and 96 of them sit in the KOS phone column
# alone — scraped out of "Board member 2006-2010" on an about page.
_YEAR_RANGE = re.compile(r"^(19|20)\d{2}\s*[-–—]\s*(19|20)\d{2}$")


def _is_phone_like(value: str) -> bool:
    text = str(value or "").strip()
    if not text:
        return False
    if _COORDINATE.match(text) or _YEAR_RANGE.match(text):
        return False
    digits = re.sub(r"\D", "", text)
    if len(digits) < 7 or len(digits) > 15:
        return False
    if _BARE_DIGITS.match(text) and len(text) >= 13 and not text.startswith("00"):
        return False
    return True


def _clean_phone_list(value: str) -> str:
    """A phone column with the scrape residue taken out, order preserved.

    Returns "" when nothing in the cell survives, which the payload builder
    then drops — better an absent field than a field holding a page id.
    """
    parts = [part.strip() for part in re.split(r"\s*[;|]\s*|,\s+", str(value or "")) if part.strip()]
    kept = [part for part in parts if _is_phone_like(part)]
    return "; ".join(kept)


def _clean_profile_value(value: str | None) -> str:
    """Normalize source records without treating names as scraped page titles."""
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    if text.lower() in {"n/a", "na", "none", "null", "-", "--", "not found", "unknown"}:
        return ""
    return text if any(character.isalnum() for character in text) else ""


def _row_payload(row: dict[str, str], source: Source) -> dict[str, str]:
    """The sheet's row, renamed onto the canonical columns and cleaned.

    Only the columns that carry something survive. A key present with an empty
    string is indistinguishable from a key that is absent once it reaches the
    UI, and the UI has to decide whether to draw a field at all.

    A header mapped to None is read and thrown away on purpose — see the
    ORIGINAL columns in `_WDO_COLUMNS`. Dropping it here rather than leaving it
    unmapped is the difference between "we decided this is not a finding" and
    "nobody noticed this column", and only one of those survives a re-read of
    the sheet six months from now.
    """
    canonical: dict[str, str] = {}
    for header, value in row.items():
        name = source.columns.get(str(header or "").strip())
        if not name or name not in ALL_COLUMNS:
            continue
        cleaned = (
            _clean_profile_value(value) if name in INPUT_COLUMNS
            else _clean(value, as_url=name.endswith("_url"))
        )
        # Phone columns get the extra pass. Applied here rather than inside
        # `_clean` so that a value which merely LOOKS numeric in some other
        # column — a house number, a suite — is never judged as a phone.
        if cleaned and name in ("public_phones", "place_phone"):
            cleaned = _clean_phone_list(cleaned)
        # First non-empty wins: two headers may map to one canonical name and
        # a later blank must not wipe an earlier value.
        if cleaned and not canonical.get(name):
            canonical[name] = cleaned
    return canonical


def _row_field(row: dict[str, str], source: Source, canonical_name: str) -> str:
    """One canonical field straight off a raw sheet row, for the columns that
    are not part of the payload (`result_status`, `local_customer_id`)."""
    for header, value in row.items():
        if source.columns.get(str(header or "").strip()) == canonical_name:
            cleaned = _clean(value)
            if cleaned:
                return cleaned
    return ""


def fetch_rows(tab: Tab) -> list[dict[str, str]]:
    request = urllib.request.Request(
        tab.export_url, headers={"User-Agent": "Mozilla/5.0 (compatible; TDO-OS)"}
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        text = response.read().decode("utf-8", errors="replace")
    return list(csv.DictReader(io.StringIO(text)))


def sync_store(store: str) -> dict[str, Any]:
    """Re-read ONE store's tabs and replace that store's rows.

    Replace, not merge with what is already stored: the sheet is the only
    writer, so a row that has gone from it has gone for good, and merging
    across syncs would strand it here forever.

    Scoped by store, so a failure reading one workbook cannot empty another
    store's cache — which a single global DELETE would have done.

    Every source row is retained with its provenance. The compatibility cache
    combines only agreeing or complementary values. Customer-specific reads
    resolve candidate identities before combining fields; tab order never
    decides which conflicting value belongs to a customer.

    The swap happens inside one transaction, so a reader never sees a store's
    rows missing between the delete and the insert.
    """
    source = SOURCES[store]
    now = datetime.now(timezone.utc).isoformat()

    merged: dict[str, dict[str, Any]] = {}
    sheet_rows = 0
    skipped_no_name = 0
    per_tab: list[dict[str, Any]] = []
    source_rows: list[tuple] = []

    for tab in source.tabs:
        rows = fetch_rows(tab)
        if rows and not any(
            source.columns.get(str(header).strip()) == "input_customer_name"
            for header in rows[0]
        ):
            raise ValueError(f"{source.store} tab {tab.gid} is missing its customer-name column")
        sheet_rows += len(rows)
        tab_stored = 0
        for row_number, row in enumerate(rows, start=2):
            declared_store = str(row.get("Store") or row.get("store") or row.get("Store / Brand") or "").strip().upper()
            if declared_store and declared_store != store:
                raise ValueError(f"{store} tab {tab.gid} row {row_number} declares store {declared_store}")
            payload = _row_payload(row, source)
            name = payload.get("input_customer_name", "")
            source_rows.append((store, tab.gid, row_number, match_key(name),
                                _dumps(payload), _dumps(row)))
            if not name:
                skipped_no_name += 1
                continue
            key = match_key(name)
            existing = merged.get(key)
            if existing is None:
                merged[key] = {
                    "payload": payload,
                    "variants": [payload],
                    "name": name,
                    "local_customer_id": _row_field(row, source, "local_customer_id")
                    or _clean(row.get("local_customer_id")),
                    "result_status": _row_field(row, source, "result_status"),
                }
                tab_stored += 1
            else:
                existing["variants"].append(payload)
                # Preserve metadata; profile and findings are resolved below.
                for field in ("local_customer_id", "result_status"):
                    found = _row_field(row, source, field)
                    if found and not existing.get(field):
                        existing[field] = found
        per_tab.append({"gid": tab.gid, "rows": len(rows), "new_customers": tab_stored})

    # ── Rows with nothing usable are not stored ───────────────────────────
    # A row is kept when it carries a FINDING (a storefront, a link) OR any of
    # the store's own profile fields (company, email, phone, address, country).
    #
    # The first version kept findings only, and dropped every "we looked and
    # found nothing" row — 2,874 in WDO's second tab, 3,107 in IA's. That threw
    # away exactly the data Customer Details was missing: those rows still carry
    # the customer's company, phone and address from the store, and for most of
    # IA the record has none of the three. A row is dropped now only when there
    # is genuinely nothing in it to show or compare against.
    #
    # `dropped_no_findings` keeps its name so the API response shape does not
    # change for existing callers; it now counts rows with nothing usable.
    dropped_no_findings = 0
    prepared: list[tuple] = []
    for key, item in merged.items():
        payload, conflicts = _agreed_payload(item["variants"])
        # The compatibility cache must never expose a blend of identities.
        emails = {_email_key(p.get("input_email")) for p in item["variants"] if p.get("input_email")}
        if len(emails) > 1:
            payload = {"input_customer_name": item["name"]}
        item["payload"] = payload
        if conflicts:
            item["result_status"] = "requires_review"
        if not conflicts and not any(payload.get(name) for name in (*BUSINESS_COLUMNS, *LINK_COLUMNS, *PROFILE_INPUT_COLUMNS)):
            dropped_no_findings += 1
            continue
        prepared.append((
            source.store,
            key,
            item["local_customer_id"],
            item["name"],
            payload.get("input_company", ""),
            item["result_status"],
            _dumps(payload),
            now,
        ))

    # A batch write from a background job, so it takes the serialisation helper
    # the backend standards require: `background_sync_context` marks the block
    # so `get_db` acquires the global write lock and opens an IMMEDIATE
    # transaction. Without it this DELETE-then-insert races the other sync
    # loops for the same file, and the loser raises "database is locked" —
    # intermittently, and only under load, which is the worst way for it to
    # show up.
    #
    # API reads are unaffected: they skip the lock entirely under WAL.
    with background_sync_context(), get_db() as conn:
        ensure_schema(conn)
        conn.execute("DELETE FROM customer_directory_source_rows WHERE store = ?", (source.store,))
        conn.executemany("""INSERT INTO customer_directory_source_rows
                            (store, gid, row_number, match_key, payload, raw_cells)
                            VALUES (?, ?, ?, ?, ?, ?)""", source_rows)
        conn.execute("DELETE FROM customer_directory_details WHERE store = ?", (source.store,))
        conn.executemany(
            """INSERT INTO customer_directory_details
               (store, match_key, local_customer_id, customer_name, company,
                result_status, payload, synced_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            prepared,
        )

    return {
        "store": source.store,
        "tabs": per_tab,
        "sheet_rows": sheet_rows,
        "stored": len(prepared),
        "skipped_no_name": skipped_no_name,
        "dropped_no_findings": dropped_no_findings,
        "synced_at": now,
        "sheet_url": source.sheet_url,
    }


# ── Storefront names that complete a company name ───────────────────────────
_NAME_TOKEN = re.compile(r"[^\W_]+", re.UNICODE)
MAX_EXTRA_NAME_WORDS = 2


def _name_tokens(value: str | None) -> list[str]:
    return _NAME_TOKEN.findall(str(value or "").lower())


def storefront_completes_company(company: str | None, storefront: str | None) -> bool:
    """True when the storefront is the company's own name with a word or two
    added — "Alexa Avenue" -> "Alexa Avenue Boutique", "Ever After Boutique" ->
    "Ever After Bridal Boutique".

    Every word of the company must appear in the storefront IN ORDER, and the
    storefront may add at most two. Measured on the live sheets, that admits the
    22 genuine completions and nothing else: a longer storefront is a
    description ("Gearbox Boutique - Formal Gowns, Weddings & Event Dresses Gold
    Coast"), not a name.

    Deliberately NOT applied to `website_business_name`. That column is a web
    page's title, and the same test there would rename "Linda Werkheiser" to
    "Linda Lee Werkheiser Obituary" and "Auma" to "Contacts worldwide | AUMA".
    """
    company_words = _name_tokens(company)
    storefront_words = _name_tokens(storefront)
    extra = len(storefront_words) - len(company_words)
    if not company_words or not 1 <= extra <= MAX_EXTRA_NAME_WORDS:
        return False
    remaining = iter(storefront_words)
    return all(word in remaining for word in company_words)


def apply_storefront_company_names() -> dict[str, int]:
    """Write the storefront's fuller name into `customer_company_override`
    where it completes the synced company, and withdraw names the rule set
    earlier that no longer qualify.

    Only ever touches overrides the rule owns (`customer_company_override_auto
    = 1`) or empty ones. A company a person typed is never replaced.
    """
    from services.customer_master_service import _ensure_table

    _ensure_table()
    applied = withdrawn = 0
    with background_sync_context(), get_db() as conn:
        ensure_schema(conn)
        directory_rows = {
            (row["store"], row["match_key"]): row
            for row in conn.execute("SELECT * FROM customer_directory_details")
        }

        customers = conn.execute(
            """SELECT id, store, customer_name, customer_company, customer_email,
                      customer_company_override, customer_company_override_auto
               FROM customer_master"""
        ).fetchall()
        # Built once, not per customer: see `_has_name_collision`.
        name_counts = Counter((str(c["store"] or "").upper(), match_key(c["customer_name"])) for c in customers)
        # Only a directory entry that carries a storefront can rename anyone.
        # Resolving identity for the other ~11,000 customers was pure cost.
        with_storefront = {
            (row["store"], row["match_key"])
            for row in conn.execute("SELECT store, match_key, payload FROM customer_directory_source_rows")
            if '"place_title"' in (row["payload"] or "")
        } | {key for key, row in directory_rows.items() if '"place_title"' in (row["payload"] or "")}
        for customer in customers:
            override = str(customer["customer_company_override"] or "").strip()
            rule_owned = bool(customer["customer_company_override_auto"])
            if override and not rule_owned:
                continue                                  # a person chose this; hands off
            key = (str(customer["store"] or "").upper(), match_key(customer["customer_name"]))
            if key not in with_storefront and not (override and rule_owned):
                continue                                  # nothing to apply and nothing to withdraw
            directory_row = directory_rows.get(key)
            selected = _resolve_source_rows(conn, directory_row, customer, name_counts)[0] if directory_row else {}
            storefront = selected.get("place_title")
            wanted = storefront if storefront and storefront_completes_company(customer["customer_company"], storefront) else None
            if wanted and wanted != override:
                conn.execute(
                    "UPDATE customer_master SET customer_company_override = ?, customer_company_override_auto = 1 WHERE id = ?",
                    (wanted, customer["id"]),
                )
                applied += 1
            elif not wanted and override and rule_owned:
                conn.execute(
                    "UPDATE customer_master SET customer_company_override = NULL, customer_company_override_auto = 0 WHERE id = ?",
                    (customer["id"],),
                )
                withdrawn += 1
    return {"applied": applied, "withdrawn": withdrawn}


def withdraw_storefront_company_names() -> dict[str, int]:
    """Clear every company override the storefront rule set (never a typed one)."""
    from services.customer_master_service import _ensure_table

    _ensure_table()
    with background_sync_context(), get_db() as conn:
        withdrawn = conn.execute(
            """UPDATE customer_master
                  SET customer_company_override = NULL, customer_company_override_auto = 0
                WHERE customer_company_override_auto = 1"""
        ).rowcount
    return {"applied": 0, "withdrawn": withdrawn}


def sync(store: str | None = None) -> dict[str, Any]:
    """Every store's sheet, or one named store.

    ONE SHEET FAILING DOES NOT FAIL THE REST. Four workbooks means four chances
    of a revoked share link or a Google hiccup, and the old all-or-nothing
    behaviour would have meant a single bad sheet leaving the other three
    stale with nothing said about it. Each store is reported on individually
    and the caller is told which ones failed.
    """
    stores = [store] if store else list(SOURCES)
    results: dict[str, Any] = {}
    errors: dict[str, str] = {}
    for name in stores:
        if name not in SOURCES:
            errors[name] = "unknown store"
            continue
        try:
            results[name] = sync_store(name)
        except Exception as exc:                      # noqa: BLE001 - reported, not swallowed
            errors[name] = f"{type(exc).__name__}: {exc}"

    # Customer Details no longer takes anything from these sheets, so the
    # storefront rule no longer renames companies; renames it made earlier are
    # withdrawn. A company a person typed is untouched.
    try:
        company_names = withdraw_storefront_company_names()
    except Exception as exc:                              # noqa: BLE001 - reported, not swallowed
        company_names = {"applied": 0, "withdrawn": 0}
        errors["company_names"] = f"{type(exc).__name__}: {exc}"

    return {
        "stores": results,
        "company_names": company_names,
        "errors": errors,
        "stored": sum(r["stored"] for r in results.values()),
        "sheet_rows": sum(r["sheet_rows"] for r in results.values()),
        "synced_at": max((r["synced_at"] for r in results.values()), default=None),
        "ok": not errors,
    }


def _dumps(value: dict[str, str]) -> str:
    import json
    return json.dumps(value, ensure_ascii=False)


def _loads(value: str | None) -> dict[str, str]:
    import json
    try:
        parsed = json.loads(value or "{}")
        return parsed if isinstance(parsed, dict) else {}
    except (ValueError, TypeError):
        return {}


def _agreed_payload(variants: list[dict[str, str]]) -> tuple[dict[str, str], list[str]]:
    """Fill complementary fields; retain disagreements for review, never pick a winner."""
    payload: dict[str, str] = {}
    conflicts: list[str] = []
    for field in ALL_COLUMNS:
        # An email spelt with different capitals is the same address, so it is
        # one value, not a disagreement. The first spelling is the one kept.
        keyed = {}
        for p in variants:
            if p.get(field):
                keyed.setdefault(_email_key(p[field]) if field == "input_email" else p[field], p[field])
        values = list(keyed.values())
        if len(values) == 1 or (field == "input_customer_name" and values):
            payload[field] = values[0]
        elif values:
            conflicts.append(field)
    return payload, conflicts


def _has_name_collision(conn, row, name_counts: dict[tuple[str, str], int] | None = None) -> bool:
    # A caller resolving many customers passes the counts it built once; the
    # per-call scan below read every customer in the store for each lookup,
    # which made the storefront pass take a minute inside a write transaction.
    if name_counts is not None:
        return name_counts.get((str(row["store"] or "").upper(), row["match_key"]), 0) > 1
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'customer_master'").fetchone():
        return False
    names = conn.execute("SELECT customer_name FROM customer_master WHERE store = ?", (row["store"],)).fetchall()
    return sum(match_key(n["customer_name"]) == row["match_key"] for n in names) > 1


def _email_key(value: str | None) -> str:
    """An email as an identity: case and surrounding space ignored.

    Email addresses are case-insensitive in practice, and the two systems do not
    agree on case — measured on 16 Sep 2026, 69 customers had "Allpriss@yahoo.com"
    on the record and "allpriss@yahoo.com" in their store's sheet. Comparing
    them exactly marked each of those as a possible different person and
    withheld all of their directory data for review.
    """
    return str(value or "").strip().lower()


def _resolve_source_rows(conn, row, customer,
                         name_counts: dict[tuple[str, str], int] | None = None) -> tuple[dict[str, str], list[str]]:
    if customer is None and _has_name_collision(conn, row, name_counts):
        return {}, ["identity"]
    sources = conn.execute(
        "SELECT payload FROM customer_directory_source_rows WHERE store = ? AND match_key = ? ORDER BY gid, row_number",
        (row["store"], row["match_key"]),
    ).fetchall()
    if not sources:
        # Old caches lack source-row provenance. Do not trust a name collision.
        if customer is not None and _has_name_collision(conn, row, name_counts):
            return {}, ["identity"]
        payload = _loads(row["payload"])
        if (customer is not None and customer["customer_email"] and payload.get("input_email")
                and _email_key(customer["customer_email"]) != _email_key(payload["input_email"])):
            return {}, ["identity"]
        return payload, []
    variants = [_loads(source["payload"]) for source in sources]
    emails = {_email_key(p["input_email"]) for p in variants if p.get("input_email")}
    if customer is not None and emails:
        email = _email_key(customer["customer_email"])
        selected = [p for p in variants if _email_key(p.get("input_email")) == email] if email else []
        if selected:
            variants = selected
        elif email or len(emails) > 1:
            return {}, ["identity"]
    elif len(emails) > 1:
        return {}, ["identity"]
    if customer is not None and (not emails or not customer["customer_email"]):
        if _has_name_collision(conn, row, name_counts):
            return {}, ["identity"]
    return _agreed_payload(variants)


def for_customer(customer_name: str, store: str | None = None,
                 customer_id: int | None = None,
                 customer_ids: list[int] | None = None) -> dict[str, Any] | None:
    """One customer's enrichment, split the way the popup renders it: the
    business facts belong on Customer Info, the social links on the Link tab.

    Returns None when no sheet covers this account — which the popup reads as
    "draw nothing", not as "draw an empty card".

    STORE IS PART OF THE LOOKUP. Passing it is how a KOS customer called
    "Aileen" is kept apart from a WDO customer of the same name; 114 of KOS's
    names collide with WDO's. It stays optional only so an older caller that
    has not been updated still resolves against a unique name rather than
    breaking outright — but a caller that knows the store must pass it.
    """
    key = match_key(customer_name)
    if not key:
        return None

    # ── One store or several ──────────────────────────────────────────────
    # A customer who buys from more than one store is ONE row in the W List,
    # and the popup sends its stores joined: "WDO, FAIRE". The first version
    # of this lookup treated that string as a single store name, matched
    # nothing, and returned None — so every multi-store customer got no
    # directory data at all. Each named store is now looked up in turn, in the
    # order given, and whatever they hold is combined below.
    wanted = [name for name in (normalise_store(part) for part in str(store or "").split(",")) if name]
    requested_stores = [part.strip().upper() for part in str(store or "").split(",") if part.strip()]
    if store and not wanted and not (customer_id or customer_ids):
        # Only stores we hold no sheet for — IA-less legacy names, or anything
        # added later. Not an error: most lookups are for customers like this.
        return None

    with get_db() as conn:
        ensure_schema(conn)
        # ── Which customer, in each store ─────────────────────────────────
        # A customer who buys from several stores is several `customer_master`
        # rows shown as one W List row, and the popup sends ALL of their ids
        # with the stores joined ("WDO, FAIRE"). Each store's directory row is
        # resolved against THAT store's own customer, so the identity check
        # (exact email) runs per store.
        #
        # The first version accepted a single id and required the requested
        # stores to be exactly that one row's store. The popup always sent the
        # primary row's id, so every multi-store customer — 398 of them on
        # 16 Sep 2026 — raised here, got a 409, and showed no directory data.
        ids = [int(i) for i in (customer_ids or []) if i]
        if customer_id is not None:
            ids.append(int(customer_id))
        customer_by_store: dict[str, Any] = {}
        accepted_ids: list[int] = []
        selected_customers: list[dict] = []
        for selected_id in dict.fromkeys(ids):
            customer = conn.execute(
                "SELECT id, store, customer_name, customer_email, customer_email_override FROM customer_master WHERE id = ?",
                (selected_id,),
            ).fetchone()
            customer_store = str(customer["store"] or "").strip().upper() if customer else ""
            # An id that is not this customer, or not in a requested store, is a
            # caller error rather than something to quietly ignore.
            if (customer is None or match_key(customer["customer_name"]) != key
                    or (requested_stores and customer_store not in requested_stores)):
                raise ValueError("Customer selection does not match the requested directory")
            accepted_ids.append(int(customer["id"]))
            selected_customers.append(dict(customer))
            existing = customer_by_store.get(customer_store)
            if existing is not None:
                # The W List joins two rows of ONE store when they are the same
                # person spelt differently ("Dena Humphries" / "DENA HUMPHRIES",
                # one email). Two different emails in one store are two people,
                # and this lookup cannot answer for both.
                # A row with no email joins the emailed one — the same rule the
                # W List uses to group them (`groupCustomersByIdentity`) — and
                # the emailed row is the one resolved, since its email is the
                # identity evidence.
                existing_email = _email_key(existing["customer_email"])
                new_email = _email_key(customer["customer_email"])
                if existing_email and new_email and existing_email != new_email:
                    raise ValueError("Two different customers were selected in one store")
                if new_email and not existing_email:
                    customer_by_store[customer_store] = customer
                continue
            customer_by_store[customer_store] = customer
        if wanted:
            rows = [
                found
                for found in (
                    conn.execute(
                        "SELECT * FROM customer_directory_details WHERE store = ? AND match_key = ?",
                        (name, key),
                    ).fetchone()
                    for name in wanted
                )
                if found
            ]
        elif not requested_stores:
            rows = conn.execute(
                "SELECT * FROM customer_directory_details WHERE match_key = ? LIMIT 2", (key,)
            ).fetchall()
            if len(rows) != 1 and not selected_customers:
                return None  # A name alone cannot choose between stores.
            if len(rows) != 1:
                rows = []
        else:
            rows = []
        # A store with no selected id resolves without a customer, which still
        # refuses a name shared by two customers in that store.
        resolved = [_resolve_source_rows(conn, found, customer_by_store.get(normalise_store(found["store"])))
                    for found in rows]
    from services.recipient_profile_resolver import for_customers
    recipient = for_customers(selected_customers)
    if not rows:
        if not recipient:
            return None
        # Recipient-only responses retain the existing popup ownership contract.
        rows = [{"store": selected_customers[0]["store"], "local_customer_id": None,
                 "customer_name": customer_name, "result_status": None, "synced_at": None}]
    row = rows[0]

    # Combine the stores' payloads field by field, first non-empty wins, in the
    # order the stores were asked for. Never overwrite: a later store filling a
    # gap is the point; a later store replacing a value would make the answer
    # depend on which shop happened to be listed second.
    merged_payload: dict[str, str] = {}
    review_fields = sorted({field for _, conflicts in resolved for field in conflicts})
    for selected, _ in resolved:
        for field, value in selected.items():
            if value and not merged_payload.get(field):
                merged_payload[field] = value

    payload = merged_payload
    business = {name: payload[name] for name in BUSINESS_COLUMNS if payload.get(name)}
    links = {name: payload[name] for name in LINK_COLUMNS if payload.get(name)}
    # The store's own profile fields for this customer — what fills an EMPTY
    # Customer Details box. Returned separately from `business` and `links`
    # because they mean something different: those are discoveries, these are
    # the store's record, and the popup treats the two differently.
    inputs = {name: payload[name] for name in PROFILE_INPUT_COLUMNS if payload.get(name)}
    # A row with nothing in any of the three is still possible in principle
    # (sync drops them, an older cache may not have), and a card with nothing
    # in it is worse than no card.
    if not business and not links and not inputs and not review_fields and not recipient:
        return None

    source = SOURCES.get(row["store"])
    return {
        "store": row["store"],
        # Every customer this answer was resolved for, so the popup can refuse
        # a response that belongs to a customer it is no longer showing.
        # `customer_id` stays for older callers: set only when exactly one.
        # Every accepted id, including a row that joined another in its store,
        # so the popup's ownership check holds whichever row is the primary.
        "customer_ids": sorted(accepted_ids),
        "customer_id": (next(iter(customer_by_store.values()))["id"] if len(customer_by_store) == 1 else None),
        "review_fields": review_fields,
        # Every store that contributed, so the popup can tell a merged answer
        # from a single-store one.
        "stores": [found["store"] for found in rows],
        "local_customer_id": row["local_customer_id"],
        "customer_name": row["customer_name"],
        "company": payload.get("input_company", ""),
        "result_status": row["result_status"],
        "business": business,
        "links": links,
        # The address the enrichment run was GIVEN. Usually a copy of the one on
        # the customer record, but not always — a shop that moved, or a second
        # location, leaves a different line here. It was stored all along and
        # returned to nobody, so the UI could not tell it existed.
        "input_address": payload.get("input_address", ""),
        "inputs": inputs,
        "synced_at": row["synced_at"],
        "sheet_url": source.sheet_url if source else "",
        "recipient": recipient,
    }


def status() -> dict[str, Any]:
    """What the local copy holds, per store and in total.

    Per store, because "4,100 rows" says nothing about whether KOS's sheet has
    ever been read. The Connections card draws one line per source from this.
    """
    with get_db() as conn:
        ensure_schema(conn)
        rows = conn.execute(
            """SELECT store, COUNT(*) AS n, MAX(synced_at) AS last
               FROM customer_directory_details GROUP BY store"""
        ).fetchall()
        total = conn.execute(
            "SELECT COUNT(*) AS n, MAX(synced_at) AS last FROM customer_directory_details"
        ).fetchone()

    by_store = {r["store"]: {"rows": r["n"], "synced_at": r["last"]} for r in rows}
    return {
        "rows": total["n"] if total else 0,
        "synced_at": total["last"] if total else None,
        "stores": [
            {
                "store": source.store,
                "label": source.label,
                "rows": by_store.get(source.store, {}).get("rows", 0),
                "synced_at": by_store.get(source.store, {}).get("synced_at"),
                "sheet_url": source.sheet_url,
                "tabs": [{"gid": tab.gid, "url": tab.sheet_url} for tab in source.tabs],
                "env_var": source.env_var,
            }
            for source in SOURCES.values()
        ],
        # For the Connections card: what it is reading and how often, so the
        # source is described in one place instead of being restated in the UI.
        "sheet_url": SOURCES["FAIRE"].sheet_url,
        "sheet_tab": SHEET_TAB,
        "sheet_gid": SOURCES["FAIRE"].tabs[0].gid,
        "env_var": "FAIRE_DETAILS_SHEET_URL",
        "refresh_hours": getattr(settings, "DIRECTORY_REFRESH_HOURS", 12),
        "columns": list(ALL_COLUMNS),
    }
