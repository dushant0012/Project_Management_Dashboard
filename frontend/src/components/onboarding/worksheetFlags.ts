export const worksheetFlagOptions = ["Y", "N"].map(value => ({ value, label: value }));

export function worksheetFlag(value?: string) {
  const normalized = value?.trim().toUpperCase();
  return normalized === "Y" || normalized === "N" ? normalized : "";
}
