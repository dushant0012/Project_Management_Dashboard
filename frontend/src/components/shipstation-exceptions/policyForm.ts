export function parseHolidays(value: string): string[] {
  const dates = [...new Set(value.split(/[\s,]+/).filter(Boolean))].sort();
  if (dates.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) throw new Error("Enter holidays as real dates, YYYY-MM-DD.");
  return dates;
}

export function parseStoreMapping(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of value.split(/\r?\n/).map(text => text.trim()).filter(Boolean)) {
    const match = /^([A-Za-z0-9_-]+)\s*=\s*([^=]+)$/.exec(line);
    if (!match || !match[2].trim()) throw new Error("Use one store mapping per line: TDO = ShipStation store ID.");
    const code = match[1].toUpperCase();
    if (Object.hasOwn(result, code)) throw new Error(`Store ${code} appears more than once.`);
    result[code] = match[2].trim();
  }
  return result;
}
