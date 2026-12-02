export type ValueColors = { pillColor?: string; textColor?: string };
export type ColumnColors = ValueColors & { headerLabel?: string; emoji?: string; color?: string; valueColors?: Record<string, ValueColors> };
export type ColumnColorPatch = { [K in keyof Omit<ColumnColors, "valueColors" | "headerLabel">]?: string | null };
export const colorValueKey = (value: unknown) => String(value ?? "").trim().toLowerCase();

export function resolveColumnColors(column: ColumnColors | undefined, value: unknown): ColumnColors | undefined {
  if (!column) return undefined;
  return { ...column, ...column.valueColors?.[colorValueKey(value)] };
}

export function patchColumnColors(column: ColumnColors, patch: ColumnColorPatch, value?: string | null): ColumnColors {
  const next = { ...column };
  if (value != null) {
    const key = colorValueKey(value);
    if (!key) return next;
    const colors = { ...next.valueColors?.[key] };
    for (const field of ["pillColor", "textColor"] as const) {
      if (patch[field] !== undefined) {
        if (patch[field]) colors[field] = patch[field]!;
        else delete colors[field];
      }
    }
    next.valueColors = { ...next.valueColors };
    if (Object.keys(colors).length) next.valueColors[key] = colors;
    else delete next.valueColors[key];
    if (!Object.keys(next.valueColors).length) delete next.valueColors;
  } else {
    for (const field of ["emoji", "color", "pillColor", "textColor"] as const) {
      if (patch[field] !== undefined) {
        if (patch[field]) next[field] = patch[field]!;
        else delete next[field];
      }
    }
  }
  return next;
}

/** Preserve display labels while merging data values and normalized saved keys. */
export function columnColorOptions(values: unknown[]): string[] {
  const labels = new Map<string, string>();
  for (const value of values) {
    const label = String(value ?? "").trim();
    const key = colorValueKey(label);
    if (key && !labels.has(key)) labels.set(key, label);
  }
  return [...labels.values()].sort((a, b) => a.localeCompare(b));
}
