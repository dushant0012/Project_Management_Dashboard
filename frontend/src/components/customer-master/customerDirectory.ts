/** The Assigned roster plus saved authors, including former team members. */
export function customerAssigneeNames(roster: readonly string[], history: readonly string[]): string[] {
  const names = new Map<string, string>();
  for (const value of [...roster, ...history]) {
    const name = value.trim();
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

export interface CustomerProfile {
  id?: number;
  customer_name?: string | null;
  store?: string | null;
  customer_company?: string | null;
  customer_email?: string | null;
  customer_phone?: string | null;
  customer_address?: string | null;
  customer_country?: string | null;
  customer_city?: string | null;
  customer_province?: string | null;
  customer_zip?: string | null;
  /** Display-only provenance; never seeded into profile edit drafts. */
  _recipient_address_location_complete?: boolean;
}

export interface DirectoryProfile {
  customer_id?: number | null;
  customer_ids?: number[];
  customer_name: string;
  store?: string;
  inputs?: Partial<Record<string, string>>;
  recipient?: {
    inputs?: Partial<Record<string, string>>;
    facts?: RecipientFact[];
    matched_profile_count: number;
    review_fields?: string[];
    address_location_complete?: boolean;
  };
}

export interface RecipientFact {
  key: string;
  label: string;
  value: string;
  kind: "company" | "email" | "phone" | "address" | "address_line2" | "address_line3" | "country";
}

export const sameText = (a: unknown, b: unknown) =>
  String(a || "").trim().replace(/\s+/g, " ").toLowerCase()
    === String(b || "").trim().replace(/\s+/g, " ").toLowerCase();

const COUNTRY_ALIASES: Record<string, string> = {
  usa: "United States", us: "United States", "u.s.": "United States", "u.s.a.": "United States",
  "united states of america": "United States", uk: "United Kingdom", "u.k.": "United Kingdom",
};

/** Existing Country-box derivation, shared by display and extra deduplication.
 * This is a display value; profile editors still seed only record columns. */
export function displayCountry(c: CustomerProfile | null): string | null {
  if (c?.customer_country) return c.customer_country;
  const parts = String(c?.customer_address || "").split(",").map(part => part.trim()).filter(Boolean);
  const candidate = parts[parts.length - 1];
  if (!candidate) return null;
  const normalized = candidate.replace(/\s+/g, " ").trim();
  return COUNTRY_ALIASES[normalized.toLowerCase()] || normalized;
}

/** Saved facts displayed in Customer Details have one editor there. */
export function remainingLinkFields<T extends { key: string }>(fields: readonly T[], displayedKeys: readonly string[]): T[] {
  const displayed = new Set(displayedKeys);
  return fields.filter(field => !displayed.has(field.key));
}

export function linkEntryChanges(
  draft: Record<string, string>, stored: Record<string, string>, displayedKeys: readonly string[],
): Record<string, string> {
  const displayed = new Set(displayedKeys);
  return Object.fromEntries(Object.entries(draft).filter(
    ([key, value]) => !displayed.has(key) && value !== stored[key],
  ));
}

/** Both ordinary and pushed cards must verify the directory's owner. */
export function directoryForCustomer<T extends DirectoryProfile>(c: CustomerProfile | null, details: T | null): T | null {
  if (!c || !details || !sameText(c.customer_name, details.customer_name)) return null;
  /* The answer names the customers it was resolved for. A merged W List row
     carries its primary row's id, which is one of those — so the check holds
     for a single-store and a multi-store customer alike, and still refuses a
     late response for a different customer. */
  const owners = details.customer_ids?.length
    ? details.customer_ids
    : details.customer_id != null ? [details.customer_id] : [];
  if (owners.length && (c.id == null || !owners.includes(c.id))) return null;
  const stores = String(c.store || "").split(",").map(store => store.trim().toUpperCase());
  return stores.includes(String(details.store || "").toUpperCase()) ? details : null;
}

export const profileFromDirectory = (c: CustomerProfile | null, details: DirectoryProfile | null) => {
  const none = { company: "", email: "", phone: "", address: "", country: "" };
  details = directoryForCustomer(c, details);
  if (!details) return none;

  // Existing store-directory values retain precedence. Recipient profiles are
  // already resolved by the server against the selected records' own emails.
  const inputs = { ...details.recipient?.inputs };
  for (const [key, value] of Object.entries(details.inputs || {})) {
    if (String(value || "").trim()) inputs[key] = value;
  }
  // A country already displayed from the record's address is not an empty
  // box. Preserve historical sheet precedence, but a recipient cannot replace it.
  const recordedCountry = displayCountry({ ...c, customer_country: String(c?.customer_country || "").trim() });
  const country = String(details.inputs?.input_country || "").trim()
    || (!recordedCountry ? String(details.recipient?.inputs?.input_country || "").trim() : "");
  const usableAddress = (value: unknown) => {
    const address = String(value || "").trim();
    return address && !sameText(address, country) && (/\d/.test(address) || address.includes(",")) ? address : "";
  };
  const address = usableAddress(inputs.input_address) || usableAddress(details.recipient?.inputs?.input_address);
  return {
    company: String(inputs.input_company || "").trim(),
    email: String(inputs.input_email || "").trim(),
    phone: String(inputs.input_phone || "").trim(),
    address,
    country,
  };
};

export const withDirectoryProfile = <T extends CustomerProfile>(c: T, details: DirectoryProfile | null): T => {
  if (!c) return c;
  const sheet = profileFromDirectory(c, details);
  const owned = directoryForCustomer(c, details);
  const recipientAddress = !String(c.customer_address || "").trim()
    && !profileFromDirectory(c, owned ? { ...owned, recipient: undefined } : null).address
    && Boolean(sheet.address);
  const preferRecord = (value: string | null | undefined, fallback: string) =>
    String(value || "").trim() ? value : fallback || value;
  const profile = {
    ...c,
    customer_company: preferRecord(c.customer_company, sheet.company),
    customer_email: preferRecord(c.customer_email, sheet.email),
    customer_phone: preferRecord(c.customer_phone, sheet.phone),
    customer_address: preferRecord(c.customer_address, sheet.address),
    customer_country: preferRecord(c.customer_country, sheet.country),
    ...(recipientAddress ? { _recipient_address_location_complete: owned?.recipient?.address_location_complete } : {}),
  };
  return {
    ...profile,
    // Seed dedupe with the actual Country box, including its established
    // address-derived value, without changing the underlying editable record.
    customer_country: profile.customer_country || displayCountry(cityStateProfile(c, profile)) || profile.customer_country,
  };
};

/* City and State are read by position, so they are only shown when the part in
   that position looks like a place name: it has a letter and no digit. Street
   numbers, flats and PO boxes all carry digits — "Villa door no.8", "5069 Glen
   Iris Ave", "Unit 3230 Box 5" were being shown as a City for 42 customers,
   from the record's own addresses as well as the sheets'. A blank City is
   honest; the full address is still shown in its own box. */
const UNIT_WORDS = /^(apt|apartment|unit|suite|floor|fl|bldg|building|room|box|po box|p\.?\s?o\.? box)\b/i;
const placeName = (part: string | undefined): string | null =>
  part && /\p{L}/u.test(part) && !/\d/.test(part) && !UNIT_WORDS.test(part) ? part : null;
// "Ste." is deliberately not a unit word: Sault Ste. Marie and Ste. Genevieve are real places.

export function displayCity(c: CustomerProfile): string | null {
  if (c?.customer_city?.trim()) return c.customer_city.trim();
  const parts = String(c?.customer_address || "").split(",").map(p => p.trim()).filter(Boolean);
  return parts.length >= 5 ? placeName(parts[parts.length - 4]) : null;
}

export function displayState(c: CustomerProfile): string | null {
  if (c?.customer_province?.trim()) return c.customer_province.trim();
  const parts = String(c?.customer_address || "").split(",").map(p => p.trim()).filter(Boolean);
  return parts.length >= 5 ? placeName(parts[parts.length - 3]) : null;
}

/* Postal code: the synced field first; for older rows, the part just before
   the country when it carries a digit ("Mandurah, 6210, Australia"). */
export function displayZip(c: CustomerProfile): string | null {
  if (c?.customer_zip?.trim()) return c.customer_zip.trim();
  const parts = String(c?.customer_address || "").split(",").map(p => p.trim()).filter(Boolean);
  const candidate = parts.length >= 3 ? parts[parts.length - 2] : "";
  return /\d/.test(candidate) && candidate.length <= 10 ? candidate : null;
}

export function cityStateProfile<T extends CustomerProfile>(record: T, profile: T): T {
  if (String(record.customer_address || "").trim()) return profile;
  if (profile._recipient_address_location_complete === false) return { ...profile, customer_address: "" };
  const parts = String(profile.customer_address || "").split(",").map(p => p.trim()).filter(Boolean);
  const city = displayCity(profile) || "";
  const state = displayState(profile) || "";
  const clear = parts.length >= 5 && /\d/.test(parts[parts.length - 2])
    && /\p{L}/u.test(city) && /\p{L}/u.test(state) && !/\d/.test(city + state);
  return clear ? profile : { ...profile, customer_address: "" };
}

export const FACT = {

  kindOf(value: string): "url" | "email" | "phone" | "address" | "text" {
    const text = String(value || "").trim();
    if (/^https?:\/\//i.test(text)) return "url";
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return "email";

    const digitCount = (text.match(/\d/g) || []).length;
    const letterCount = (text.match(/[a-z]/gi) || []).length;
    if (digitCount >= 7 && letterCount <= 3) return "phone";

    if (/^\d+[a-z]?\s+\S/i.test(text)) return "address";
    if (/\b\d{5}(-\d{4})?\b/.test(text) && /[a-z]/i.test(text)) return "address";
    if (text.split(",").filter(part => part.trim()).length >= 3 && /\d/.test(text)) return "address";
    return "text";
  },

  parts(value: string): string[] {
    const text = String(value || "").trim();
    if (!text) return [];

    if (FACT.kindOf(text) === "address" || FACT.kindOf(text) === "url") return [text];
    const split = text.split(/\s*[;|]\s*|,\s+(?=[^\s])/).map(part => part.trim()).filter(Boolean);
    return split.length > 1 ? split : [text];
  },
};

const textKey = (value: string) => {
  const kind = FACT.kindOf(String(value || ""));
  // Emails are compared without case: "Heather.Husband86@gmail.com" on the
  // record and "heather.husband86@gmail.com" in a sheet are one address, and
  // comparing them exactly showed 14 customers their own email a second time.
  if (kind === "email") return String(value || "").trim().toLowerCase();
  const text = String(value || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  return kind === "url" ? text : text.replace(/[^\p{L}\p{N}]+/gu, "");
};
const phoneKey = (value: string) => String(value || "").replace(/\D+/g, "").slice(-10);
// "0544044739" is "966544044739" dialled locally: the trunk 0 and country code
// differ, the subscriber digits do not. A 9+ digit tail match is the same line;
// two full 10-digit keys must still be equal, so 201-… and 301-… stay distinct.
const samePhone = (a: string, b: string) => {
  if (a === b) return true;
  const [x, y] = [a.replace(/^0+/, ""), b.replace(/^0+/, "")];
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 9 && short.length < long.length && long.endsWith(short);
};

const ADDRESS_WORDS: Record<string, string> = {
  st: "street", str: "street", rd: "road", ave: "avenue", av: "avenue",
  dr: "drive", ln: "lane", blvd: "boulevard", ct: "court", pl: "place",
  hwy: "highway", pkwy: "parkway", cir: "circle", sq: "square", ter: "terrace",
  ste: "suite", apt: "suite", unit: "suite", fl: "floor",
  n: "north", s: "south", e: "east", w: "west",
  ne: "northeast", nw: "northwest", se: "southeast", sw: "southwest",
};

const STREET_TYPES = new Set([
  "street", "road", "avenue", "drive", "lane", "boulevard", "court", "place",
  "highway", "parkway", "circle", "square", "terrace", "trail", "way", "walk",
]);
const DIRECTIONS = new Set([
  "north", "south", "east", "west", "northeast", "northwest", "southeast", "southwest",
]);
const ADDRESS_NOISE = new Set([
  "street", "road", "avenue", "drive", "lane", "boulevard", "court", "place",
  "highway", "parkway", "circle", "square", "terrace", "suite", "floor",
  "north", "south", "east", "west", "northeast", "northwest", "southeast",
  "southwest", "united", "states", "usa", "canada", "apt", "etc", "and",
]);

const foldAccents = (value: string) =>
  String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss");
const addressWords = (value: string) =>
  foldAccents(String(value || "")).toLowerCase().replace(/[.,#]/g, " ").split(/\s+/)
    .filter(Boolean).map(word => ADDRESS_WORDS[word] ?? word);
const addressFacts = (value: string) => {
  const words = addressWords(value);
  const text = words.join(" ");

  const streetLine = addressWords(String(value || "").split(",")[0] || "");

  const withoutHouse = text.replace(/^\s*\d+[a-z]?\s+/i, " ");
  const nameish = (list: string[]) =>
    new Set(list.filter(word => word.length > 2 && !/^\d/.test(word) && !ADDRESS_NOISE.has(word)));
  return {

    zip: (withoutHouse.match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/)?.[1]
      || withoutHouse.match(/\b([a-z]\d[a-z]\s?\d[a-z]\d)\b/i)?.[1]
      || withoutHouse.match(/\b([a-z]{1,2}\d[a-z\d]?\s?\d[a-z]{2})\b/i)?.[1]
      || withoutHouse.match(/\b(\d{4})\b/)?.[1]
      || "").replace(/\s+/g, "").toLowerCase(),

    house: text.match(/^\s*(\d+)/)?.[1] || "",

    unit: String(value || "").toLowerCase()
      .match(/(?:\b(?:suite|ste|unit|apt)\b\.?\s*|#\s*)([a-z0-9][a-z0-9-]*)/i)?.[1] || "",

    suffix: text.match(/^\s*\d+([a-z])\b/)?.[1] || "",

    streetType: streetLine.find(word => STREET_TYPES.has(word)) || "",
    direction: streetLine.find(word => DIRECTIONS.has(word)) || "",
    street: nameish(streetLine),
    names: nameish(words),
    numbers: new Set(words.filter(word => /^\d+[a-z]?$/.test(word)).map(word => word.replace(/[a-z]$/, ""))),
    all: new Set(words.filter(word => word.length > 1)),
  };
};

const sameAddress = (a: string, b: string) => {
  if (!String(a || "").trim() || !String(b || "").trim()) return false;
  const left = addressFacts(a);   // the record
  const right = addressFacts(b);  // the sheet

  if (left.zip && right.zip && left.zip !== right.zip) return false;

  if (left.suffix && right.suffix && left.suffix !== right.suffix) return false;

  const streetNameShared = left.street.size > 0 && right.street.size > 0
    && [...left.street].some(word => right.street.has(word));
  if (streetNameShared) {
    if (left.streetType && right.streetType && left.streetType !== right.streetType) return false;
    if (left.direction && right.direction && left.direction !== right.direction) return false;
  }

  const leftUnit = left.unit || left.suffix;
  if (right.unit && right.unit !== leftUnit && !left.all.has(right.unit)) return false;

  const contained = (small: typeof left, large: typeof right) =>
    small.names.size > 0
    && [...small.names].every(word => large.names.has(word))
    && (!small.house || large.numbers.has(small.house));
  if (contained(right, left) || contained(left, right)) return true;

  if (left.street.size && right.street.size) {
    const shared = [...left.street].some(word => right.street.has(word))
      || [...right.street].every(word => left.names.has(word))
      || [...left.street].every(word => right.names.has(word));
    if (!shared) return false;
  }
  if (left.house && right.house && left.house !== right.house) return false;
  if (left.zip && right.zip && left.house && right.house) return true;

  const [small, large] = left.all.size <= right.all.size ? [left.all, right.all] : [right.all, left.all];
  if (!small.size) return false;
  return [...small].filter(word => large.has(word)).length / small.size >= 0.7;
};

const sameName = (a: string, b: string) => {
  const [x, y] = [textKey(a), textKey(b)];
  return Boolean(x) && x === y;
};

const countryNames = new Intl.DisplayNames(["en"], { type: "region" });
const countryKey = (value: unknown) => {
  const text = String(value || "").trim();
  const alias: Record<string, string> = { usa: "US", "united states of america": "US", uk: "GB" };
  const code = alias[text.toLowerCase()] || text;
  const name = /^[a-z]{2}$/i.test(code) ? countryNames.of(code.toUpperCase()) || code : code;
  return textKey(name.replace(/&/g, " and ").normalize("NFD").replace(/\p{M}+/gu, ""));
};

export function createExtraDetailsFilter(known: CustomerProfile, fullerName?: string | null) {
  const recordPhones = new Set(FACT.parts(String(known?.customer_phone || "")).map(phoneKey).filter(Boolean));
  const recordEmails = new Set(FACT.parts(String(known?.customer_email || "")).map(textKey).filter(Boolean));
  const recordAddresses = [String(known?.customer_address || "")].filter(part => part.trim());
  const recordNames = [known?.customer_company, known?.customer_name, known?.customer_country].map(v => String(v || "")).filter(Boolean);

  const recordAddressWords = new Set(recordAddresses.flatMap(addr => addressWords(addr)));

  const shownPhones = new Set<string>();
  const shownEmails = new Set<string>();
  const shownText = new Set<string>();
  const shownAddresses: string[] = [];

  const fuller = fullerName;
  if (fuller) shownText.add(textKey(fuller));

  const isKnown = (value: string) => {
    const kind = FACT.kindOf(value);
    if (kind === "phone") {
      const key = phoneKey(value);
      return !key || [...recordPhones, ...shownPhones].some(known => samePhone(known, key));
    }
    if (kind === "email") {
      const key = textKey(value);
      return !key || recordEmails.has(key) || shownEmails.has(key);
    }
    if (kind === "address") {
      return recordAddresses.some(addr => sameAddress(addr, value))
        || shownAddresses.some(addr => sameAddress(addr, value));
    }
    const key = textKey(value);
    if (!key) return true;
    if (shownText.has(key)) return true;
    if (kind === "url") return false;
    if (known.customer_country && countryKey(value) === countryKey(known.customer_country)) return true;
    // The Address box already names its country: "US" beside "…, United States" is not new.
    if (recordAddresses.length && countryKey(value) === countryKey(displayCountry({ customer_address: recordAddresses[0] }))) return true;
    if (recordNames.some(name => sameName(name, value))) return true;

    // Unit numbers and single-letter units carry meaning: "Suite 5" is new
    // beside Suite 4, while a standalone "4" already present there is not.
    const words = addressWords(value);
    return words.length > 0 && (words.every(word => recordAddressWords.has(word))
      || shownAddresses.some(address => {
        const shownWords = new Set(addressWords(address));
        return words.every(word => shownWords.has(word));
      }));
  };

  const remember = (value: string) => {
    const kind = FACT.kindOf(value);
    if (kind === "phone") shownPhones.add(phoneKey(value));
    else if (kind === "email") shownEmails.add(textKey(value));
    else if (kind === "address") shownAddresses.push(value);
    else shownText.add(textKey(value));
  };

  const freshParts = (raw: string) => {

    const pieces = FACT.parts(raw);
    if (pieces.length === 1 && isKnown(raw)) return "";
    const kept: string[] = [];
    for (const part of pieces) {
      if (isKnown(part)) continue;
      remember(part);
      kept.push(part);
    }
    const value = kept.join(", ");

    if (kept.length > 1 && FACT.kindOf(value) === "text" && isKnown(value)) return "";
    return value;
  };

  return freshParts;
}

/** Uses the SAME accumulator as sheet/manual extras in the page, so variants
 * cannot repeat a Customer Details value or an earlier Extra Details tile. */
export function recipientFactsForCustomer(
  customer: CustomerProfile,
  details: DirectoryProfile | null,
  freshParts = createExtraDetailsFilter(withDirectoryProfile(customer, details)),
  corrections: Record<string, string> = {},
): RecipientFact[] {
  const source = directoryForCustomer(customer, details)?.recipient;
  const facts = source?.facts || [];
  const labels: Record<RecipientFact["kind"], string> = {
    company: "Recipient company", email: "Recipient email", phone: "Recipient phone",
    address: "Recipient address", address_line2: "Recipient address line 2",
    address_line3: "Recipient address line 3", country: "Recipient country",
  };
  // Corrections belong to the record, even if a later source replacement no
  // longer contains that fact. The key carries its kind so it remains editable.
  const corrected: RecipientFact[] = [];
  for (const [key, value] of Object.entries(corrections)) {
    if (!value.trim()) continue;
    const existing = facts.find(fact => fact.key === key);
    if (existing) { corrected.push({ ...existing, value }); continue; }
    const kind = key.match(/^recipient_(company|email|phone|address|address_line2|address_line3|country)_[a-f0-9]{20}$/)?.[1] as RecipientFact["kind"] | undefined;
    if (kind) corrected.push({ key, value, kind, label: labels[kind] });
  }
  return [...corrected, ...facts.filter(fact => !corrections[fact.key]?.trim())].flatMap(fact => {
    const raw = String(corrections[fact.key] || fact.value || "").trim();
    const value = freshParts(raw);
    // The export stores ISO codes; the box beside it says "United States", not "US".
    const shown = fact.kind === "country" && value === raw && /^[a-z]{2}$/i.test(raw)
      ? countryNames.of(raw.toUpperCase()) || raw : value;
    return value ? [{ ...fact, value: shown }] : [];
  });
}

/** Persist only edits, not a filtered/formatted version of a sheet value. */
export function extraDetailsAfterEdit(
  draft: Record<string, string>,
  initial: Record<string, string>,
  stored: Record<string, string>,
  sheet: ReadonlyMap<string, string>,
): Record<string, string> {
  const next = { ...stored };
  for (const key of new Set([...Object.keys(initial), ...Object.keys(draft)])) {
    const value = String(draft[key] || "").trim();
    if (value === String(initial[key] || "").trim()) continue;
    if (!value || value === String(sheet.get(key) || "").trim()) delete next[key];
    else next[key] = value;
  }
  return next;
}

/* ── One W List row per PERSON, not per name ───────────────────────────────
 * A customer who buys from several stores is several `customer_master` rows,
 * and the W List has always shown them as one row. It grouped by name alone,
 * and that joined different people: "Amanda" in WDO and "amanda" in WDO, with
 * different emails, became one row with both shops' spend, orders and
 * directory data. Removing the grouping instead would split every genuine
 * multi-store customer into a row per store.
 *
 * So rows are grouped by name AND by email:
 *   • rows with the same email (case and spaces ignored) are one person;
 *   • a row with no email — every FAIRE customer has none — joins the group
 *     only when that name has exactly ONE emailed person; with two, there is
 *     no way to know which, so it stays on its own;
 *   • when nobody under the name has an email, the rows are kept together, as
 *     they always were: there is no evidence they are different people.
 *
 * Group order follows the first row of each group, so sorting is preserved.
 */
export interface IdentityRow {
  id?: number | null;
  source_customer_id?: string | null;
  store?: string | null;
  customer_name?: string | null;
  customer_email?: string | null;
}

const emailKey = (value: unknown) => String(value || "").trim().toLowerCase();

export function groupCustomersByIdentity<T extends IdentityRow>(rows: readonly T[]): T[][] {
  const byName = new Map<string, T[]>();
  for (const row of rows) {
    const name = String(row.customer_name || "").trim().replace(/\s+/g, " ").toLowerCase();
    const bucket = byName.get(name);
    if (bucket) bucket.push(row);
    else byName.set(name, [row]);
  }

  const groupOf = new Map<T, T[]>();
  for (const bucket of byName.values()) {
    const sourceIds = new Map<string, Set<string>>();
    for (const row of bucket) {
      if (!row.source_customer_id || !row.store) continue;
      const ids = sourceIds.get(row.store) || new Set<string>();
      ids.add(row.source_customer_id);
      sourceIds.set(row.store, ids);
    }
    if ([...sourceIds.values()].some(ids => ids.size > 1)) {
      for (const row of bucket) groupOf.set(row, [row]);
      continue;
    }
    const byEmail = new Map<string, T[]>();
    const withoutEmail: T[] = [];
    for (const row of bucket) {
      const key = emailKey(row.customer_email);
      if (!key) { withoutEmail.push(row); continue; }
      const group = byEmail.get(key);
      if (group) group.push(row);
      else byEmail.set(key, [row]);
    }
    const groups = [...byEmail.values()];
    if (groups.length === 0) groups.push(withoutEmail.splice(0));
    else if (groups.length === 1) groups[0].push(...withoutEmail.splice(0));
    for (const row of withoutEmail) groups.push([row]);
    for (const group of groups) for (const row of group) groupOf.set(row, group);
  }

  const ordered: T[][] = [];
  const seen = new Set<T[]>();
  for (const row of rows) {
    const group = groupOf.get(row)!;
    if (seen.has(group)) continue;
    seen.add(group);
    ordered.push([...group].sort((a, b) => rows.indexOf(a) - rows.indexOf(b)));
  }
  return ordered;
}

/** Every `customer_master` id behind a W List row: one for an ordinary row,
 *  one per underlying row for a merged one. Saves and directory lookups use
 *  this, so a merged customer is written and resolved as all of its rows. */
export function customerRowIds(customer: { id?: number | null; _merged?: boolean; _rows?: readonly IdentityRow[] } | null): number[] {
  if (!customer) return [];
  const source = customer._merged && Array.isArray(customer._rows) ? customer._rows.map(row => row.id) : [customer.id];
  return [...new Set(source.map(Number).filter(id => Number.isInteger(id) && id > 0))];
}
