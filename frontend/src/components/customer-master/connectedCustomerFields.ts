export type ConnectedRow = Record<string, string>;

export const normalizedCustomerField = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

export const CUSTOMER_FIELD_ALIASES = {
  name: ["customername", "customer", "fullname", "clientname", "buyername", "contactname"],
  email: ["customeremail", "email", "emailaddress", "contactemail", "buyeremail"],
  phone: ["customerphone", "phone", "phonenumber", "contactphone", "mobile", "mobilenumber"],
  company: ["customercompany", "company", "companyname", "business", "businessname"],
  address: ["customeraddress", "address", "streetaddress", "shippingaddress", "billingaddress"],
  city: ["customercity", "city", "shippingcity", "billingcity"],
  state: ["customerstate", "state", "province", "region", "shippingstate", "billingstate"],
  country: ["customercountry", "country", "shippingcountry", "billingcountry"],
} as const;

export function connectedFieldValue(row: ConnectedRow, aliases: readonly string[]) {
  const aliasSet = new Set(aliases);
  const match = Object.entries(row).find(([header, value]) => aliasSet.has(normalizedCustomerField(header)) && String(value || "").trim());
  return match ? String(match[1]).trim() : "";
}

export function connectedCustomerRecord(row: ConnectedRow) {
  const name = connectedFieldValue(row, CUSTOMER_FIELD_ALIASES.name);
  const email = connectedFieldValue(row, CUSTOMER_FIELD_ALIASES.email);
  const phone = connectedFieldValue(row, CUSTOMER_FIELD_ALIASES.phone);
  const company = connectedFieldValue(row, CUSTOMER_FIELD_ALIASES.company);
  const address = connectedFieldValue(row, CUSTOMER_FIELD_ALIASES.address);
  const city = connectedFieldValue(row, CUSTOMER_FIELD_ALIASES.city);
  const state = connectedFieldValue(row, CUSTOMER_FIELD_ALIASES.state);
  const country = connectedFieldValue(row, CUSTOMER_FIELD_ALIASES.country);
  return { name, email, phone, company, address, city, state, country, hasCustomerData: Boolean(name || email || phone || company || address || city || state || country) };
}

export function connectedRecordKey(row: ConnectedRow, fallback: string) {
  const customer = connectedCustomerRecord(row);
  return customer.name || customer.email || fallback;
}
