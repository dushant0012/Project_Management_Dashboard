export type TableDateRange = { start: string; end: string };
export function tableDateISO(value: string): string {
  const text = value.trim().replace(/\s+(PT|PST|PDT)$/i, "");
  const date = /^\d{5}(\.\d+)?$/.test(text)
    ? new Date(new Date(1899, 11, 30).getTime() + Number(text) * 86400000)
    : new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00` : text);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function matchesTableDateRange(value: string, range: TableDateRange): boolean {
  if (!range.start && !range.end) return true;
  const day = tableDateISO(value);
  return Boolean(day) && (!range.start || day >= range.start) && (!range.end || day <= range.end);
}
