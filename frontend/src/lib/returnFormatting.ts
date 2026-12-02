export function formatReturnMoney(value: number | string | null | undefined, currency: string | null | undefined = "USD"): string {
  const amount = value == null || value === "" || !currency ? 0 : Number(value);
  const formatted = (Number.isFinite(amount) ? amount : 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency && currency !== "USD" ? `${currency} ${formatted}` : `$${formatted}`;
}

export function formatReturnDate(value?: string | null): string {
  if (!value) return "—";
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "—";
  const date = new Date(`${day}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return "—";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
