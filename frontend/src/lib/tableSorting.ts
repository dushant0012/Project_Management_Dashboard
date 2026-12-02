const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** Compare complete sheet values, keeping numeric identifiers and date columns meaningful. */
export function compareTableCellValues(left: string, right: string, dateColumn = false): number {
  if (dateColumn) {
    const timestamp = (value: string) => {
      const text = value.trim().replace(/\s+(PT|PST|PDT)$/i, "");
      return /^\d{5}(\.\d+)?$/.test(text)
        ? new Date(1899, 11, 30).getTime() + Number(text) * 86400000
        : new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00` : text).getTime();
    };
    const a = timestamp(left), b = timestamp(right);
    if (Number.isFinite(a) && Number.isFinite(b)) return a - b;
  }
  const numeric = (value: string) => /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value.trim());
  if (numeric(left) && numeric(right)) return Number(left.replace(/,/g, "")) - Number(right.replace(/,/g, ""));
  return collator.compare(left, right);
}
